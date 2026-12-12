# The build script supplies a clean, allowlisted context with production dependencies only.
FROM gcr.io/distroless/nodejs22-debian12:nonroot@sha256:13593b7570658e8477de39e2f4a1dd25db2f836d68a0ba771251572d23bb4f8e
WORKDIR /app
COPY --chown=65532:65532 apps ./apps
USER 65532:65532
ENV NODE_ENV=production
EXPOSE 8787
CMD ["apps/mcp-server/dist/index.mjs"]
