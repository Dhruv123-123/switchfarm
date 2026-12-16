import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { PiSettings } from "./settings.ts";

export const piClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("pi"),
  label: "Pi",
  acpRegistryAgentIds: ["pi-acp"],
  settingsSchema: PiSettings,
  // Pi lists models only for vendors it has a key for, so a pasted key is all the setup it needs.
  environmentFields: [
    {
      name: "OPENROUTER_API_KEY",
      label: "OpenRouter API key",
      description: "Optional. Lists every OpenRouter model in this instance.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "XAI_API_KEY",
      label: "xAI API key",
      description: "Optional. Grok models billed to your xAI credits.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "GEMINI_API_KEY",
      label: "Gemini API key",
      description: "Optional. Gemini models billed to your Google AI key.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "OPENAI_API_KEY",
      label: "OpenAI API key",
      description: "Optional. GPT models billed to your OpenAI API credits.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "ANTHROPIC_API_KEY",
      label: "Anthropic API key",
      description:
        "Optional. Claude models billed to your Anthropic Console credits, not a Claude subscription.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "AZURE_OPENAI_API_KEY",
      label: "Azure OpenAI API key",
      description: "Optional. Use with the Azure resource name below.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "AZURE_OPENAI_RESOURCE_NAME",
      label: "Azure OpenAI resource name",
      description: "The name alone, as in https://NAME.openai.azure.com.",
      placeholder: "my-resource",
    },
    {
      name: "AZURE_OPENAI_DEPLOYMENT_NAME_MAP",
      label: "Azure deployment names",
      description:
        "Optional. Only when a deployment is not named after its model: model=deployment pairs, comma separated.",
      placeholder: "gpt-5=my-gpt5",
    },
    {
      name: "GROQ_API_KEY",
      label: "Groq API key",
      description: "Optional.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "CEREBRAS_API_KEY",
      label: "Cerebras API key",
      description: "Optional.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "MISTRAL_API_KEY",
      label: "Mistral API key",
      description: "Optional.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "DEEPSEEK_API_KEY",
      label: "DeepSeek API key",
      description: "Optional.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "TOGETHER_API_KEY",
      label: "Together AI API key",
      description: "Optional.",
      placeholder: "Paste API key",
      sensitive: true,
    },
    {
      name: "FIREWORKS_API_KEY",
      label: "Fireworks API key",
      description: "Optional.",
      placeholder: "Paste API key",
      sensitive: true,
    },
  ],
  icon: {
    viewBox: "165.29 165.29 469.43 469.43",
    fill: { light: "#0F0F0F", dark: "#F5F5F5" },
    paths: [
      {
        d: "M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z",
        fillRule: "evenodd",
      },
      { d: "M517.36 400H634.72V634.72H517.36Z" },
    ],
  },
});
