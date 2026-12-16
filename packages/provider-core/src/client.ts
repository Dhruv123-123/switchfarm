import type { ProviderDriverKind } from "@t3tools/contracts";
import type * as Schema from "effect/Schema";

export type ProviderSettingsSchema = {
  readonly fields: Readonly<Record<string, Schema.Top>>;
} & Schema.Top;

export interface ProviderEnvironmentField {
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly placeholder?: string;
  readonly sensitive?: boolean;
}

export interface ProviderIcon {
  readonly viewBox: string;
  readonly fill: { readonly light: string; readonly dark: string };
  readonly paths: ReadonlyArray<{
    readonly d: string;
    readonly fillRule?: "evenodd" | "nonzero";
    readonly fill?: { readonly light: string; readonly dark: string };
    readonly gradient?: ProviderIconGradient;
  }>;
}

export interface ProviderIconGradient {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly stops: ReadonlyArray<{ readonly offset: number; readonly color: string }>;
}

export interface ProviderClientDefinition {
  readonly driverKind: ProviderDriverKind;
  readonly label: string;
  readonly icon?: ProviderIcon;
  /** Model-name family prefixes the provider's own icon already shows, e.g. "Claude ". */
  readonly modelFamilies?: ReadonlyArray<string>;
  readonly settingsSchema: ProviderSettingsSchema;
  readonly environmentFields?: ReadonlyArray<ProviderEnvironmentField>;
  readonly hasDefaultInstance?: boolean;
  readonly badgeLabel?: string;
  /** `false` lists the provider under Add provider's "Show more" instead of up front. */
  readonly featured?: boolean;
  /** ACP Registry entries for this same agent, left out of Add provider's Registry list. */
  readonly acpRegistryAgentIds?: ReadonlyArray<string>;
  /** `true` when a command sharing a skill's name runs natively, so composers offer it over the skill. */
  readonly nativeCommandsShadowSkills?: boolean;
}

export function defineProviderClient<const Definition extends ProviderClientDefinition>(
  definition: Definition,
): Definition {
  return definition;
}

export interface ProviderClientRegistry {
  readonly definitions: ReadonlyArray<ProviderClientDefinition>;
  readonly get: (
    driverKind: ProviderDriverKind | undefined,
  ) => ProviderClientDefinition | undefined;
}

export function makeProviderClientRegistry(
  definitions: ReadonlyArray<ProviderClientDefinition>,
): ProviderClientRegistry {
  const byDriverKind = new Map<ProviderDriverKind, ProviderClientDefinition>();
  for (const definition of definitions) {
    if (byDriverKind.has(definition.driverKind)) {
      throw new Error(`Provider driver '${definition.driverKind}' is defined more than once.`);
    }
    byDriverKind.set(definition.driverKind, definition);
  }
  return {
    definitions,
    get: (driverKind) => (driverKind === undefined ? undefined : byDriverKind.get(driverKind)),
  };
}

/** Runs Claude Code against a Microsoft Foundry resource, so its use is billed to Azure. */
export const claudeFoundryEnvironmentFields: ReadonlyArray<ProviderEnvironmentField> = [
  {
    name: "CLAUDE_CODE_USE_FOUNDRY",
    label: "Bill to Azure (Microsoft Foundry)",
    description:
      "Optional. Set to 1 on an instance that should run Claude through your Azure resource instead of a Claude sign-in.",
    placeholder: "1",
  },
  {
    name: "ANTHROPIC_FOUNDRY_RESOURCE",
    label: "Azure Foundry resource name",
    description: "The name alone, not a URL.",
    placeholder: "my-resource",
  },
  {
    name: "ANTHROPIC_FOUNDRY_API_KEY",
    label: "Azure Foundry API key",
    description: "From Endpoints and keys in the Foundry portal. Leave empty to use az login.",
    placeholder: "Paste API key",
    sensitive: true,
  },
  {
    name: "ANTHROPIC_DEFAULT_OPUS_MODEL",
    label: "Azure Opus deployment",
    description: "Your deployment's name for the Opus model.",
    placeholder: "claude-opus-4-8",
  },
  {
    name: "ANTHROPIC_DEFAULT_SONNET_MODEL",
    label: "Azure Sonnet deployment",
    description: "Your deployment's name for the Sonnet model.",
    placeholder: "claude-sonnet-5",
  },
  {
    name: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    label: "Azure Haiku deployment",
    description: "Your deployment's name for the Haiku model.",
    placeholder: "claude-haiku-4-5",
  },
];
