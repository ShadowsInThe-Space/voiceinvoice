function normalizeCustomerName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s*(gmbh|ag|ohg|kg|e\.k\.|ug|gbr|inc\.|ltd\.?|co\.?)\s*/gi, '')
    .trim();
}

/**
 * Selects the closest contained company name above the caller's threshold.
 * @param name - Name to look up.
 * @param customers - Local active customers.
 * @param minimumScore - Exclusive similarity threshold used by the caller.
 * @returns The first highest-scoring candidate, if any.
 */
export function matchCustomer<T extends { name: string }>(
  name: string,
  customers: T[],
  minimumScore: number
): T | undefined {
  const search = normalizeCustomerName(name);
  let best: T | undefined;
  let bestScore = minimumScore;
  for (const customer of customers) {
    const candidate = normalizeCustomerName(customer.name);
    if (candidate.includes(search) || search.includes(candidate)) {
      const score =
        Math.min(candidate.length, search.length) / Math.max(candidate.length, search.length);
      if (score > bestScore) {
        best = customer;
        bestScore = score;
      }
    }
  }
  return best;
}
