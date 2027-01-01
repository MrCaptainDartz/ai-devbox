// Typecheck stub for Ansible-templated server/config.ts.j2.
export const RUNTIME_CONFIG: {
  readonly sandboxUser: string;
  readonly helperBin: string;
  readonly wrapBin: string;
  readonly paseoBin: string;
  readonly paseoUserHome: string;
  readonly sshHost: string;
  readonly endpointKey: string;
  readonly projectsRoot: string;
  readonly nativeBotEnabled: boolean;
  readonly botRoot: string;
  readonly botsPluginEnabled: boolean;
  readonly botsPluginRoot: string;
  readonly botsPluginHostDir: string;
  readonly botsPluginSettingsFile: string;
  readonly workRoot: string;
  readonly stateFile: string;
  readonly lanEnabled: boolean;
  readonly forwardPortBase: number;
  readonly forwardPortSpan: number;
  readonly forwardTlsHost: string;
  readonly forwardTlsCertFile: string;
  readonly forwardTlsKeyFile: string;
  readonly agents: readonly string[];
  readonly agyBin: string;
  readonly vibeAuthBin: string;
  readonly models: readonly string[];
  readonly ollamaUsageEnabled: boolean;
  readonly ollamaUsageBin: string;
  readonly ollamaHelperBin: string;
  readonly ollamaUser: string;
  readonly gatewayEnabled: boolean;
  readonly gatewayHelperBin: string;
} = {
  sandboxUser: "devbox",
  helperBin: "/usr/local/bin/devbox-workspace",
  wrapBin: "/usr/local/bin/devbox-wrap",
  paseoBin: "/home/paseo/.npm-global/bin/paseo",
  paseoUserHome: "/home/paseo",
  sshHost: "127.0.0.1",
  endpointKey: "/home/paseo/.ssh/endpoint_ed25519",
  projectsRoot: "/home/paseo/projects",
  nativeBotEnabled: true,
  botRoot: "/home/paseo/bot",
  botsPluginEnabled: false,
  botsPluginRoot: "/home/paseo/.paseo/plugin-data/paseo-bots/shared/Bots",
  botsPluginHostDir: "/home/paseo/bots",
  botsPluginSettingsFile: "/home/paseo/.paseo/plugin-settings/paseo-bots/bots.json",
  workRoot: "/home/paseo/work",
  stateFile: "/home/paseo/.paseo/msb-workspaces.json",
  lanEnabled: true,
  forwardPortBase: 2400,
  forwardPortSpan: 100,
  forwardTlsHost: "",
  forwardTlsCertFile: "/etc/paseo/forward-tls.crt",
  forwardTlsKeyFile: "/etc/paseo/forward-tls.key",
  agents: ["pi", "antigravity", "mistral-vibe"],
  agyBin: "/usr/local/bin/agy",
  vibeAuthBin: "/usr/local/bin/devbox-vibe-auth",
  models: ["fast-cloud"],
  ollamaUsageEnabled: true,
  ollamaUsageBin: "/usr/local/bin/ollama-cloud-usage",
  ollamaHelperBin: "/usr/local/sbin/devbox-ollama",
  ollamaUser: "ollama",
  gatewayEnabled: true,
  gatewayHelperBin: "/usr/local/sbin/devbox-gateway",
};
