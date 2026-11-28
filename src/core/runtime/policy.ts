import { lstatSync, readdirSync, type Dirent } from "node:fs";
import { basename, join } from "node:path";

export interface PolicyCtx {
  repo: string;
  id: string;
  /** Project Hermes home (HERMES_HOME). */
  home: string;
  runDir: string;
  forceHome: string;
  userHome: string;
  otherRepos: string[];
  otherHomes: string[];
  allowDomains: string[];
  leasePaths: string[];
  planDir?: string;
}

const HERMES_SECRETS = [
  ".env",
  "auth.json",
  "config.yaml",
  "state.db",
  "state.db-wal",
  "state.db-shm",
  "sessions",
  "platforms",
  "memories",
  "pairing",
  "gateway",
  "gateway.sock",
  "gateway-connections.json",
  "channel_directory.json",
  "bot_relay",
  "kanban.db",
  "projects.db",
  "runtime",
  "logs",
  "SOUL.md",
];

const HOME_SECRETS = [
  ".ssh",
  ".aws",
  ".config/gh",
  ".docker",
  ".netrc",
  ".npmrc",
  ".gitconfig",
  ".claude.json",
  ".codex",
];

const FORBIDDEN_SUBSTRINGS = ["bypassPermissions", "dangerously", "danger-full-access", "--yolo"];
const FORBIDDEN_EXACT = new Set(["-s", "--sandbox"]);

function listDirs(dir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function existsAndNotSymlink(path: string): boolean {
  try {
    return !lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function findLeasePaths(home: string): string[] {
  const installs = join(home, "installs");
  const found: string[] = [];
  for (const install of listDirs(installs)) {
    const installDir = join(installs, install);
    const candidates: string[] = [
      join(installDir, "pm-runtime", ".prepare.lock"),
      join(installDir, ".install.lock"),
    ];
    for (const generation of listDirs(join(installDir, "pm-runtime", "generations"))) {
      candidates.push(join(installDir, "pm-runtime", "generations", generation, ".leases"));
    }
    for (const environment of listDirs(join(installDir, "environments"))) {
      candidates.push(join(installDir, "environments", environment, ".leases"));
      candidates.push(join(installDir, "environments", environment, ".lease-managed"));
    }
    for (const candidate of candidates) {
      if (existsAndNotSymlink(candidate)) found.push(candidate);
    }
  }
  return found.sort();
}

export function writableSet(ctx: PolicyCtx): string[] {
  return [
    ctx.repo,
    ctx.runDir + "/shim",
    join(ctx.forceHome, "worker-state", ctx.id),
    ctx.forceHome + "/slots",
    ctx.home + "/logs",
    ctx.home + "/spawn-ledger.json",
    ctx.home + "/spawn-ledger.json.lock",
    ...ctx.leasePaths,
    ...(ctx.planDir === undefined ? [] : [ctx.planDir]),
  ];
}

export function denyReadSet(ctx: PolicyCtx): string[] {
  return [
    ...HERMES_SECRETS.map((name) => ctx.userHome + "/.hermes/" + name),
    ...HOME_SECRETS.map((name) => ctx.userHome + "/" + name),
    ctx.forceHome + "/force.db",
    ctx.forceHome + "/force.db-wal",
    ctx.forceHome + "/force.db-shm",
    ...ctx.otherRepos,
    ...ctx.otherHomes,
    ...ctx.otherHomes.map((home) => join(ctx.forceHome, "worker-state", basename(home))),
    ...ctx.otherHomes.map((home) => join(ctx.forceHome, "plans", basename(home))),
  ];
}

export interface ClaudeFilesystem {
  allowWrite: string[];
  denyWrite: string[];
  denyRead: string[];
}

export interface ClaudeSettings {
  sandbox: {
    enabled: boolean;
    autoAllowBashIfSandboxed: boolean;
    allowUnsandboxedCommands: boolean;
    filesystem: ClaudeFilesystem;
    network: {
      allowedDomains: string[];
      allowUnixSockets: string[];
      allowLocalBinding: boolean;
    };
  };
  permissions: { deny: string[] };
}

export function claudeSettings(ctx: PolicyCtx): ClaudeSettings {
  return {
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: writableSet(ctx),
        denyWrite: [
          ctx.repo + "/dream_build.md",
          ctx.runDir + "/plan-tools",
          ctx.home + "/config.yaml",
          ctx.home + "/.env",
          ctx.home + "/SOUL.md",
          ctx.home + "/hooks",
          ctx.home + "/plugins",
          ctx.home + "/skills",
        ],
        denyRead: denyReadSet(ctx),
      },
      network: {
        allowedDomains: ["localhost", "127.0.0.1", ...ctx.allowDomains],
        allowUnixSockets: [ctx.home + "/gateway.sock"],
        allowLocalBinding: true,
      },
    },
    permissions: {
      deny: [
        "Bash(git push:*)",
        "Bash(sudo:*)",
        "Read(" + ctx.userHome + "/.ssh/**)",
        "Read(" + ctx.userHome + "/.hermes/.env)",
        "Read(" + ctx.userHome + "/.aws/**)",
        "Read(" + ctx.forceHome + "/force.db)",
      ],
    },
  };
}

export function tomlString(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("TOML string contains a control character");
  }
  return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function tomlTable(entries: Array<[string, string]>): string {
  return "{" + entries.map(([key, value]) => `${tomlString(key)}=${value}`).join(",") + "}";
}

export function codexArgs(ctx: PolicyCtx): string[] {
  const filesystem = new Map<string, string>();
  filesystem.set(":minimal", tomlString("read"));
  filesystem.set(":root", tomlString("read"));
  filesystem.set(":tmpdir", tomlString("write"));
  filesystem.set(":slash_tmp", tomlString("write"));

  for (const path of writableSet(ctx)) {
    if (!filesystem.has(path)) filesystem.set(path, tomlString("write"));
  }

  // Read-only/deny always wins over an allow, and TOML forbids duplicate keys.
  const protect = (path: string, value: string): void => {
    filesystem.delete(path);
    filesystem.set(path, value);
  };
  for (const path of [
    ctx.repo + "/dream_build.md",
    ctx.runDir + "/plan-tools",
    ctx.home + "/config.yaml",
    ctx.home + "/.env",
    ctx.home + "/hooks",
    ctx.home + "/plugins",
    ctx.home + "/skills",
  ]) {
    protect(path, tomlString("read"));
  }
  for (const path of denyReadSet(ctx)) {
    protect(path, tomlString("deny"));
  }
  filesystem.set(":workspace_roots", '{"."="write"}');

  const domains = new Map<string, string>();
  for (const domain of ["localhost", "127.0.0.1", ...ctx.allowDomains]) {
    if (!domains.has(domain)) domains.set(domain, tomlString("allow"));
  }

  const unixSockets: Array<[string, string]> = [
    [ctx.home + "/gateway.sock", tomlString("allow")],
  ];

  return [
    "-c",
    'default_permissions="force"',
    "-c",
    "features.network_proxy=true",
    "-c",
    `permissions.force.filesystem=${tomlTable(Array.from(filesystem))}`,
    "-c",
    "permissions.force.network.enabled=true",
    "-c",
    "permissions.force.network.allow_local_binding=true",
    "-c",
    `permissions.force.network.domains=${tomlTable(Array.from(domains))}`,
    "-c",
    `permissions.force.network.unix_sockets=${tomlTable(unixSockets)}`,
  ];
}

export function assertNoBypass(argv: string[]): void {
  for (const arg of argv) {
    if (FORBIDDEN_EXACT.has(arg) || FORBIDDEN_SUBSTRINGS.some((token) => arg.includes(token))) {
      throw new Error(`forbidden sandbox-bypass argument: ${JSON.stringify(arg)}`);
    }
  }
}
