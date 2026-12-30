/**
 * The docs' sections (one folder of content/docs each, in sidebar order) and the old flat page
 * addresses that moved into them. Plain data: vite.config.ts reads it for the host's redirects.
 */
export const DOCS_SECTIONS: readonly { folder: string; title: string }[] = [
  { folder: "get-started", title: "Get Started" },
  { folder: "providers", title: "Providers" },
  { folder: "agents", title: "Agents and Chats" },
  { folder: "workspace", title: "Workspace" },
  { folder: "tools", title: "Tools" },
  { folder: "remote", title: "Remote and Cloud" },
  { folder: "customize", title: "Customize" },
  { folder: "security", title: "Security" },
  { folder: "reference", title: "Reference" },
];

export function docsSectionTitle(folder: string): string | undefined {
  return DOCS_SECTIONS.find((section) => section.folder === folder)?.title;
}

/** Old slug (under /docs/) → new slug. */
export const DOCS_REDIRECTS: Readonly<Record<string, string>> = {
  install: "get-started/install",
  chats: "agents/chats",
  worktrees: "agents/worktrees-and-run-groups",
  changes: "workspace/changes-and-review",
  fleet: "tools/fleet",
  "browser-and-canvas": "workspace/browser",
  "cloud-machines": "remote/cloud-machines",
  relay: "remote/relay",
  "web-and-phone": "remote/web-and-phone",
  settings: "customize/settings",
  "privacy-and-security": "security/privacy",
  troubleshooting: "reference/troubleshooting",
};
