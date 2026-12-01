import { readFileSync } from "node:fs";
import { defineConfig } from "mygo-cli";

const signingIdentity = process.env.MACOS_SIGNING_IDENTITY;
const notaryProfile = process.env.MACOS_NOTARY_PROFILE;
const updatePublicKey = process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY;
const updateURL = process.env.BRANDY_AGENT_UPDATE_URL;
const updateGithub = process.env.BRANDY_AGENT_UPDATE_GITHUB;
const version =
  process.env.BRANDY_AGENT_VERSION ??
  readFileSync(new URL("./VERSION", import.meta.url), "utf8").trim();

export default defineConfig({
  name: "brandy-agent",
  slug: "brandy-agent",
  identifier: "org.brandy-agent.desktop",
  windows: { displayName: "brandy" },
  version,
  resources: [
    "LICENSE",
    "NOTICE.md",
    "LICENSES",
    ...(process.env.BRANDY_AGENT_RELEASE_NOTICES ? [process.env.BRANDY_AGENT_RELEASE_NOTICES] : []),
  ],
  ...(updatePublicKey && (updateURL || updateGithub)
    ? {
        updates: {
          publicKey: updatePublicKey,
          ...(updateURL ? { url: updateURL } : { github: updateGithub }),
          deltas: 0,
        },
      }
    : {}),
  macos: {
    infoPlist: { CFBundleDisplayName: "brandy", CFBundleName: "brandy" },
    ...(signingIdentity
      ? {
          signingIdentity,
          ...(notaryProfile ? { notarize: { keychainProfile: notaryProfile } } : {}),
        }
      : {}),
  },
  devUrl: "http://localhost:5173",
  devCommand: "bun run dev:web",
  buildCommand: "bun run build:web",
  frontendDist: "frontend/dist",
  bindings: "frontend/src/mygo.ts",
  out: "build",
});
