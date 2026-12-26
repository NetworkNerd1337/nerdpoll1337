/**
 * The AI providers host identification (#199) can use, and what the interface
 * says about each. A local one runs at an address the administrator gives; a
 * cloud one at the provider's own address, which nobody can change.
 */
export const PROVIDER_KINDS = ["ollama", "compatible", "anthropic", "openai", "xai"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export type ProviderInfo = {
  kind: ProviderKind;
  label: string;
  /** It runs at an address the administrator gives. */
  local: boolean;
  /** Models to look for first, the recommended one at the top. */
  suggested: { id: string; note: string }[];
  /** Where a cloud provider's API keys are made. */
  keyUrl: string;
};

export const PROVIDERS: readonly ProviderInfo[] = [
  {
    kind: "ollama",
    label: "Ollama",
    local: true,
    suggested: [
      { id: "qwen4:35b-a3b", note: "For 64 GB of memory" },
      { id: "qwen3.8:27b", note: "For 32 to 48 GB of memory" },
    ],
    keyUrl: "",
  },
  { kind: "compatible", label: "Other local server", local: true, suggested: [], keyUrl: "" },
  {
    kind: "anthropic",
    label: "Anthropic",
    local: false,
    suggested: [
      { id: "claude-opus-5-6", note: "Recommended" },
      { id: "claude-haiku-5-5", note: "Lowest cost" },
    ],
    keyUrl: "https://platform.claude.com/settings/keys",
  },
  {
    kind: "openai",
    label: "OpenAI",
    local: false,
    suggested: [
      { id: "gpt-6.3-astra", note: "Recommended" },
      { id: "gpt-6-luna", note: "Lowest cost" },
    ],
    keyUrl: "https://platform.openai.com/api-keys",
  },
  { kind: "xai", label: "xAI", local: false, suggested: [{ id: "grok-4.7", note: "Recommended" }], keyUrl: "https://console.x.ai" },
];

export function providerInfo(kind: ProviderKind): ProviderInfo {
  return PROVIDERS.find((item) => item.kind === kind)!;
}
