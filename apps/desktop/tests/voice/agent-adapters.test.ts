// @vitest-environment node
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { VoiceAgentFactory as factory } from '../../src/lib/voice-agent/voice-agent-factory';

class Fixture extends EventEmitter {
  connected = false;
  sendAudio = vi.fn();
  sendText = vi.fn();
  sendFunctionResult = vi.fn();
  processAudio = vi.fn();
  clearHistory = vi.fn();
  cancelResponse = vi.fn();
  interrupt = vi.fn();
  connect() {
    this.connected = true;
    this.emit('connected');
  }
  disconnect() {
    this.connected = false;
    this.emit('disconnected');
  }
  startConversation() {
    this.emit('conversationStarted');
  }
  endConversation() {
    this.emit('conversationEnded');
  }
}
let transport: Fixture;
const mockTransport = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/voice-agent/gemini-live-client', () => ({
  GeminiLiveClient: mockTransport,
}));
vi.mock('../../src/lib/voice-agent/openai-realtime-client', () => ({
  OpenAIRealtimeClient: mockTransport,
}));
vi.mock('../../src/lib/voice-agent/openai-pipeline-client', () => ({
  OpenAIPipelineClient: mockTransport,
}));
vi.mock('../../src/lib/voice-agent/elevenlabs-conversational', () => ({
  ElevenLabsConversationalAgent: mockTransport,
}));

it.each(['gemini', 'openai-realtime', 'openai-pipeline', 'elevenlabs'] as const)(
  'maps %s events and lifecycle without a network connection',
  async (provider) => {
    transport = new Fixture();
    mockTransport.mockImplementation(function () {
      return transport;
    });
    const agent = factory.create({
      provider,
      apiKey: 'fixture',
      tools: [
        { name: 'preview', description: 'demo', parameters: { type: 'object', properties: {} } },
      ],
    });
    const speech = vi.fn(),
      complete = vi.fn(),
      sound = vi.fn(),
      reply = vi.fn(),
      failure = vi.fn(),
      call = vi.fn(),
      activity = vi.fn();
    agent
      .on('transcribed', speech)
      .on('turnComplete', complete)
      .on('responseAudio', sound)
      .on('responseText', reply)
      .on('error', failure)
      .on('functionCall', call)
      .on('voiceActivity', activity);
    expect(agent.isReady).toBe(false);
    await agent.connect();
    expect(agent.isReady).toBe(true);
    const bytes = new ArrayBuffer(16);
    agent.sendAudio(bytes);
    agent.sendAudio(new Blob([bytes]));
    agent.sendText('Test');
    agent.sendFunctionResult('preview', { ok: true });
    agent.interrupt();
    await vi.waitFor(() =>
      expect(
        provider === 'openai-pipeline' ? transport.processAudio : transport.sendAudio
      ).toHaveBeenCalledTimes(2)
    );
    expect(transport.sendText).toHaveBeenCalledWith('Test');
    expect(transport.sendFunctionResult).toHaveBeenCalledWith('preview', { ok: true });
    const realtime = provider === 'openai-realtime';
    if (realtime || provider === 'openai-pipeline') {
      transport.emit(realtime ? 'speechStarted' : 'transcribing');
      transport.emit(realtime ? 'transcriptDone' : 'transcribed', 'Demo');
      if (realtime) transport.emit('speechStopped');
      transport.emit('responseDelta', 'Te');
      transport.emit('responseDone', 'Test');
      transport.emit('audioDelta', bytes);
      transport.emit('audioDone');
    } else {
      const gemini = provider === 'gemini';
      transport.emit('transcriptInterim', 'De');
      transport.emit('transcriptFinal', 'Demo');
      transport.emit(gemini ? 'voiceActivity' : 'userSpeaking', true);
      transport.emit(gemini ? 'textResponse' : 'agentResponse', 'Test');
      transport.emit(gemini ? 'audioResponse' : 'audioData', bytes);
      if (!gemini) transport.emit('audioComplete');
      transport.emit('turnComplete');
    }
    if (realtime) transport.emit('functionCall', 'preview', 'id', {});
    else transport.emit('functionCall', 'preview', {});
    transport.emit('error', new Error('fixture'));
    expect(failure).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('preview', realtime ? 'id' : 'preview', {});
    expect(activity).toHaveBeenCalledWith(true);
    expect(speech).toHaveBeenLastCalledWith('Demo', true);
    expect(reply).toHaveBeenLastCalledWith('Test', false);
    expect(sound).toHaveBeenCalledWith(bytes);
    expect(complete).toHaveBeenCalledOnce();
    agent.disconnect();
    expect(agent.isReady).toBe(false);
    expect(factory.getCharacteristics(provider)).toEqual(factory.getAllCharacteristics()[provider]);
  }
);
it('selects by the requested priority and rejects unknown providers', () => {
  expect(factory.recommend({ prioritizeVoiceQuality: true })).toBe('elevenlabs');
  expect(factory.recommend({ prioritizeControl: true })).toBe('openai-pipeline');
  for (const options of [{}, { prioritizeLatency: true }, { prioritizeCost: true }])
    expect(factory.recommend(options)).toBe('gemini');
  expect(() => factory.create({ provider: 'invalid' as never, apiKey: 'fixture' })).toThrow(
    'Unknown provider'
  );
});
