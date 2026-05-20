// Prices per million tokens (USD)
const PRICING: Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number }> = {
  "claude-sonnet-4-6": { input: 3.0, output: 15.0, cacheWrite: 3.75, cacheRead: 0.30 },
  "claude-opus-4-7":   { input: 15.0, output: 75.0, cacheWrite: 18.75, cacheRead: 1.50 },
  "claude-haiku-4-5":  { input: 0.80, output: 4.0, cacheWrite: 1.0, cacheRead: 0.08 },
};

const DEFAULT_PRICE = { input: 3.0, output: 15.0, cacheWrite: 3.75, cacheRead: 0.30 };

export function calcCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheWriteTokens: number,
  cacheReadTokens: number
): number {
  const p = PRICING[model] ?? DEFAULT_PRICE;
  return (
    (inputTokens * p.input +
      outputTokens * p.output +
      cacheWriteTokens * p.cacheWrite +
      cacheReadTokens * p.cacheRead) /
    1_000_000
  );
}

export function getModelPrice(model: string) {
  return PRICING[model] ?? DEFAULT_PRICE;
}
