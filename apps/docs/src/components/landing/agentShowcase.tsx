import {
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  X,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { COLUMN } from "./geometry";

type Shot = {
  src: string;
  alt: string;
  /** The file's pixel size: reserves the frame before the image loads. */
  width: number;
  height: number;
};

type Card = {
  title: string;
  /** What you would use it for: the line above the title in the lightbox. */
  use: string;
  badge?: string;
  body: string;
  /** The docs page that explains it. */
  docs: string;
  shot: Shot;
};

/** In the order they show; the first is the wide one. */
const CARDS: Card[] = [
  {
    title: "Cloud machines",
    use: "Long runs, off your laptop",
    badge: "AWS",
    body: "Run a chat on another machine. Launch one in your AWS account, pick its size, region and lifetime, and steer the agent from your Mac, the web or your phone. It connects back over Volt Relay or Tailscale.",
    docs: "/docs/remote/cloud-machines",
    shot: {
      src: "/showcase/cloud-machine-running.webp",
      alt: "Volt's Machines tab with one AWS machine running: Ready, 51 minutes left, $0.0336 an hour, with the month's spend and hours above it",
      width: 1030,
      height: 600,
    },
  },
  {
    title: "Studio",
    use: "For editing video with agents",
    body: "A video and audio editor you share with your agents. They cut, trim and mix on the same timeline you edit, and you see every change.",
    docs: "/docs/tools/studio",
    shot: {
      src: "/showcase/studio.png",
      alt: "Volt Studio: a video timeline with clips and audio tracks, a preview and its inspector",
      width: 1250,
      height: 820,
    },
  },
  {
    title: "Volt Client",
    use: "A Postman-like tool for agents",
    badge: "HTTP",
    body: "Collections, environments, tests and load runs, like Postman, right in the editor. Agents write, send and test the requests too.",
    docs: "/docs/tools/volt-client",
    shot: {
      src: "/showcase/volt-client.png",
      alt: "Volt Client: a collection of requests, a request with its params, headers and body, and Edit with AI",
      width: 1640,
      height: 1110,
    },
  },
  {
    title: "Canvas",
    use: "For sketching ideas, like Excalidraw",
    body: "A hand-drawn whiteboard you share with agents. Sketch the idea, and the agent draws its diagrams on the same board.",
    docs: "/docs/workspace/scratch",
    shot: {
      src: "/showcase/scratch.png",
      alt: "A Volt Scratch board with a sketch and a diagram the agent drew",
      width: 2040,
      height: 1530,
    },
  },
  {
    title: "Design Canvas",
    use: "Designing screens for agents, like Figma",
    body: "Phone, tablet and desktop screens as frames on one canvas, linked into a flow you can play and comment on. Agents design on it, then build from it.",
    docs: "/docs/workspace/canvas",
    shot: {
      src: "/showcase/design-canvas.webp",
      alt: "Volt's design canvas with three phone screens an agent designed for a shop's checkout: cart, shipping and order confirmed",
      width: 2000,
      height: 1250,
    },
  },
  {
    title: "Workflows",
    use: "Agent pipelines, like n8n",
    body: "Draw a workflow on a canvas: a trigger, agent steps, checks and notifications. Simulate it, run it, or edit it as YAML.",
    docs: "/docs/tools/workflows",
    shot: {
      src: "/showcase/workflow.png",
      alt: "Volt's workflow builder: a canvas of connected steps, with Simulate, Run and YAML in the toolbar and the inspector beside it",
      width: 1640,
      height: 1111,
    },
  },
  {
    title: "Automations",
    use: "Cron-style scheduled runs",
    body: "Run an agent on a cron schedule, a webhook, or an event from GitHub, GitLab, Slack, Linear, Jira or Sentry.",
    docs: "/docs/tools/automations",
    shot: {
      src: "/showcase/automations.png",
      alt: "Volt's automation trigger menu: Scheduled, GitHub, GitLab, Slack, Microsoft Teams, Sentry, Linear, Jira and more, with GitHub's pull request events open",
      width: 970,
      height: 1148,
    },
  },
  {
    title: "Artifacts",
    use: "Every file, every version",
    badge: "New",
    body: "Each document, deck, sheet or PDF an agent makes is kept with its versions, under the chat in the sidebar. Open one, compare two versions, or roll back.",
    docs: "/docs/workspace/artifacts",
    shot: {
      src: "/showcase/artifacts-sidebar.png",
      alt: "Volt's sidebar with a chat folded open: an Artifacts group listing a presentation, a proposal with versions 2 and 1, a spreadsheet and a PDF, above 4 files to review",
      width: 1254,
      height: 1034,
    },
  },
  {
    title: "Sandboxed",
    use: "Let it run without watching",
    body: "New chats run in an OS sandbox on macOS and Linux. Their terminals, checks and MCP servers stay inside the project, and a refused action shows up as a card.",
    docs: "/docs/security/sandbox",
    shot: {
      src: "/showcase/sandbox.png",
      alt: "Volt's sandbox: a chat's sandbox settings and what it may read, write and reach",
      width: 1240,
      height: 930,
    },
  },
  {
    title: "Skills",
    use: "Teach every agent a new trick",
    badge: "skills.sh",
    body: "Find any skill from skills.sh, plus plugins and MCP servers, in one search. Add one in a click and every agent can use it.",
    docs: "/docs/customize/skills-and-plugins",
    shot: {
      src: "/showcase/skills.png",
      alt: "Volt's skills browser: a search for plugins, skills and MCPs, a Discover row, and the popular skills on skills.sh with Add buttons",
      width: 804,
      height: 954,
    },
  },
  {
    title: "Race models",
    use: "One prompt, several answers",
    body: "Send one prompt to two, three or four models at once. Each works in its own worktree; compare what they did side by side and keep the winner.",
    docs: "/docs/agents/worktrees-and-run-groups",
    shot: {
      src: "/showcase/run-group.png",
      alt: "A Volt run group: one prompt running on several models, each in its own worktree, with their results side by side",
      width: 1240,
      height: 769,
    },
  },
  {
    title: "Oversight",
    use: "Check that done means done",
    body: 'A turn audit checks an agent\'s "done" against what it really ran. Pin rules, give standing orders and a budget per chat, and answer every agent from one inbox.',
    docs: "/docs/tools/fleet",
    shot: {
      src: "/showcase/oversight.png",
      alt: "Volt's agent oversight: the Fleet inbox of agents that need you, with a turn audit",
      width: 1000,
      height: 1104,
    },
  },
  {
    title: "Voice",
    use: "Steer a run out loud",
    body: "Talk to your agents in a realtime call, with an API key or none at all. The voice hands work to the chat's agent, steers a running turn and tells you the result.",
    docs: "/docs/agents/voice",
    shot: {
      src: "/showcase/voice.png",
      alt: "Volt's voice chat with the chat's agent",
      width: 1112,
      height: 834,
    },
  },
  {
    title: "Anywhere",
    use: "Approve a command from your phone",
    body: "Pair your phone or any browser over your network or Tailscale. Follow every chat live, answer questions, approve commands and start new runs.",
    docs: "/docs/remote/web-and-phone",
    shot: {
      src: "/showcase/devices.png",
      alt: "Volt's Devices settings: pair a phone or a browser with this computer",
      width: 1100,
      height: 967,
    },
  },
  {
    title: "Orchestrator",
    use: "Split a big job into tasks",
    badge: "Subagents",
    body: "The agent that orchestrates. It splits the work into tasks, hands them to subagents, and checks each one off as it lands.",
    docs: "/docs/agents/side-chats-and-subagents",
    shot: {
      src: "/showcase/orchestrator.png",
      alt: "Volt's Tasks card above the composer, with five tasks done, one in progress, and six subagents running",
      width: 852,
      height: 738,
    },
  },
  {
    title: "Visible",
    use: "See what each turn changed",
    body: "Each change, each turn, each subagent. Every file sits under the turn that changed it, with the lines it added and removed.",
    docs: "/docs/workspace/changes-and-review",
    shot: {
      src: "/showcase/agent-turns.png",
      alt: "Volt's Agent turns tree: a turn that ran three subagents, each listing the files it changed with their line counts",
      width: 726,
      height: 794,
    },
  },
  {
    title: "In parallel",
    use: "Keep ten agents in view",
    body: "Agents run side by side. Each one keeps its model, status, and run time, and a click opens its chat beside yours.",
    docs: "/docs/agents/side-chats-and-subagents",
    shot: {
      src: "/showcase/previous-agents.png",
      alt: "Volt's Previous agents list with a subagent's hover card: its model, that it failed after 37 minutes, and a link to watch its chat",
      width: 1006,
      height: 986,
    },
  },
  {
    title: "Every model",
    use: "Switch model mid-conversation",
    body: "Claude, GPT, Gemini, Grok, or a local model in one picker. Tune context and effort per chat, and switch mid-conversation.",
    docs: "/docs/agents/models-and-providers",
    shot: {
      src: "/showcase/model-picker.png",
      alt: "Volt's model picker: provider tabs over a list of Claude models, with Sonnet 5.5 High checked, next to the context and effort menu",
      width: 946,
      height: 956,
    },
  },
  {
    title: "Accounts",
    use: "Never stop at a usage limit",
    badge: "Auto switch",
    body: "Sign in to several Claude accounts and see each one's session and weekly usage. Near a limit, Volt switches to the one with the most left.",
    docs: "/docs/agents/accounts",
    shot: {
      src: "/showcase/accounts.png",
      alt: "Volt's Claude accounts settings: two accounts with session and weekly usage bars, and Switch automatically turned on at 90% used",
      width: 970,
      height: 1148,
    },
  },
  {
    title: "Usage insights",
    use: "Know where the tokens went",
    body: "Track where your tokens and spend go. Tokens per day by kind, how much came from cache, and each model's share of the bill.",
    docs: "/docs/agents/usage",
    shot: {
      src: "/showcase/usage-insights.png",
      alt: "Volt's usage charts: tokens per day by kind with a tooltip for Oct 2, and each model's share of spend per day",
      width: 804,
      height: 954,
    },
  },
  {
    title: "Notes",
    use: "Hand a spec to a chat",
    body: "Notes with rich text, tables and drawings. Send a selection to a chat, and agents read and write notes too.",
    docs: "/docs/workspace/notes",
    shot: {
      src: "/showcase/notes.png",
      alt: "Volt Notes: a list of notes beside the editor, with a selection's Add to Chat bar",
      width: 1640,
      height: 1116,
    },
  },
];

const CARD = "rounded-[30px] bg-[#161616] p-[5px]";
const PANEL = "rounded-[25px] bg-[#0c0e0d]";
const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-white/70";

/** Cards on first view: three full rows of three. "Load all" shows the rest. */
const INITIAL = 9;

type Wide = false | "sm" | "lg" | "both";

/** Where the last card goes two columns wide so its row ends full: two columns from sm, three from lg. */
function lastWide(count: number): Wide {
  const sm = count % 2 === 1;
  const lg = count % 3 === 2;
  return sm && lg ? "both" : sm ? "sm" : lg ? "lg" : false;
}

/**
 * What the agent window shows while agents work: an even grid, three columns from lg, two from sm, a
 * plain list below. Nine cards first, then all of them. Rows always come out full: the last card
 * goes two wide where the count leaves its row short (lastWide).
 */
export function AgentShowcase() {
  const [open, setOpen] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const gridId = useId();
  const grid = useRef<HTMLUListElement>(null);
  const shown = all ? CARDS : CARDS.slice(0, INITIAL);

  const toggle = () => {
    if (all) {
      setAll(false);
      // the grid shrinks under the reader: bring the button back into view
      requestAnimationFrame(() =>
        document
          .getElementById(`${gridId}-more`)
          ?.scrollIntoView({ block: "center" }),
      );
      return;
    }
    setAll(true);
    // the first new card takes focus, so keyboard users land on what just appeared
    requestAnimationFrame(() =>
      grid.current
        ?.querySelectorAll<HTMLButtonElement>("button[data-card]")
        [INITIAL]?.focus({ preventScroll: true }),
    );
  };

  return (
    <section
      id="features"
      aria-label="Agents, in the open"
      // opaque so the column guides stop at this section; the cards draw their own edges
      className={cn(COLUMN, "relative bg-[#0a0d0c] py-20 md:py-32")}
    >
      <div className="mx-auto max-w-[760px] text-center">
        <p className="text-[14px] font-medium text-white/45 md:text-[15px]">
          Agents, in the open
        </p>
        <h2 className="mt-3 text-balance text-[32px] font-semibold leading-[1.06] tracking-[-0.03em] text-white sm:text-[44px] md:text-[52px]">
          Watch every agent work, start to finish
        </h2>
        <p className="mx-auto mt-5 max-w-[480px] text-balance text-[15px] leading-[1.6] text-white/50 md:text-[17px]">
          {CARDS.length} parts of Volt, each a real screenshot. Select one to
          see it larger.
        </p>
      </div>

      <ul
        id={gridId}
        ref={grid}
        className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 md:mt-16 lg:grid-cols-3 lg:gap-5"
      >
        {shown.map((card, index) => (
          <ShowcaseCard
            key={card.title}
            card={card}
            index={index}
            wide={index === shown.length - 1 ? lastWide(shown.length) : false}
            onOpen={setOpen}
          />
        ))}
      </ul>

      <div className="mt-10 flex justify-center md:mt-14">
        <button
          id={`${gridId}-more`}
          type="button"
          aria-expanded={all}
          aria-controls={gridId}
          onClick={toggle}
          className={cn(
            FOCUS_RING,
            "group/more inline-flex h-11 items-center gap-2 rounded-full border border-white/15 bg-white/[0.03] pr-4 pl-5 text-[15px] font-medium text-white transition-[background-color,border-color] duration-200 hover:border-white/30 hover:bg-white/[0.07]",
          )}
        >
          {all ? "Show fewer" : "Load all"}
          {all ? null : (
            <span className="text-white/45 tabular-nums">
              {CARDS.length - INITIAL} more
            </span>
          )}
          <ChevronDown
            aria-hidden
            className={cn(
              "size-4 text-white/60 transition-transform duration-300 motion-reduce:transition-none",
              all && "rotate-180",
            )}
            strokeWidth={2}
          />
        </button>
      </div>

      <Lightbox index={open} onChange={setOpen} />
    </section>
  );
}

function ShowcaseCard({
  card,
  index,
  wide,
  onOpen,
}: {
  card: Card;
  index: number;
  /** Two columns wide at that breakpoint, to keep the last row full. */
  wide: Wide;
  onOpen: (index: number) => void;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.li
      initial={reduce ? false : { opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -6% 0px" }}
      transition={{
        duration: 0.7,
        ease: [0.22, 1, 0.36, 1],
        delay: (index % 3) * 0.06,
      }}
      className={cn(
        "flex min-w-0",
        (wide === "sm" || wide === "both") && "sm:max-lg:col-span-2",
        (wide === "lg" || wide === "both") && "lg:col-span-2",
      )}
    >
      <div className="showcase-card relative isolate flex w-full min-w-0 flex-col gap-[5px] rounded-[30px] p-[5px]">
        {/* not positioned: the title's button stretches to the card, not to this panel */}
        <div className="showcase-panel rounded-[25px] px-5 py-4 lg:px-6 lg:py-5">
          <h3 className="showcase-title flex min-h-6 items-center gap-2 text-[20px] font-semibold leading-[1.2] tracking-[-0.02em] lg:text-[21px]">
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={`${card.title}: open the screenshot`}
              data-card={index}
              onClick={() => onOpen(index)}
              // stretched over the whole card, so the card is one target with one name
              className="cursor-pointer text-left outline-none after:absolute after:inset-0 after:z-10 after:rounded-[30px] focus-visible:after:ring-2 focus-visible:after:ring-white/80 focus-visible:after:ring-inset"
            >
              {card.title}
            </button>
            {card.badge ? (
              <span className={cn(BADGE, "showcase-badge")}>{card.badge}</span>
            ) : null}
            <Maximize2
              aria-hidden
              className="showcase-icon ml-auto size-4 shrink-0"
              strokeWidth={1.75}
            />
          </h3>
        </div>

        <div className="showcase-stage h-[248px] flex-1 rounded-[25px] p-2.5 sm:h-[264px] lg:h-[292px]">
          <img
            src={card.shot.src}
            alt={card.shot.alt}
            width={card.shot.width}
            height={card.shot.height}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="showcase-shot size-full select-none rounded-[15px] object-cover object-left-top"
          />
        </div>
      </div>
    </motion.li>
  );
}

const BADGE =
  "inline-flex h-[22px] items-center whitespace-nowrap rounded-full px-2 text-[11.5px] font-medium tracking-normal";

const ROUND_BUTTON =
  "grid size-9 place-items-center rounded-full bg-white/[0.08] text-white/85 transition-colors hover:bg-white/[0.16] hover:text-white";

/**
 * The opened card: its screenshot at full size with the copy and a link to its docs page. A native modal
 * dialog, so Esc closes it, focus stays inside and returns to the card on close.
 */
function Lightbox({
  index,
  onChange,
}: {
  index: number | null;
  onChange: (index: number | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const isOpen = index !== null;

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (isOpen && !el.open) el.showModal();
    if (!isOpen && el.open) el.close();
  }, [isOpen]);

  const card = index === null ? null : CARDS[index];
  const step = (by: 1 | -1) => {
    if (index === null) return;
    onChange((index + by + CARDS.length) % CARDS.length);
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onClose={() => onChange(null)}
      // a press on the backdrop lands on the dialog itself; Esc is the keyboard way out
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onChange(null);
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") step(1);
        if (event.key === "ArrowLeft") step(-1);
      }}
      className="showcase-dialog m-auto w-[min(1120px,calc(100vw-24px))] max-w-none overflow-visible bg-transparent p-0 text-left backdrop:bg-black/75 backdrop:backdrop-blur-sm"
    >
      {card ? (
        <div
          className={cn(
            CARD,
            "flex max-h-[calc(100dvh-24px)] flex-col gap-[5px] overflow-y-auto overscroll-contain lg:flex-row",
          )}
        >
          <div
            className={cn(
              PANEL,
              "flex min-w-0 flex-1 items-center justify-center p-3 md:p-5",
            )}
          >
            <img
              // remounts per card, so the fade plays on each step
              key={card.shot.src}
              src={card.shot.src}
              alt={card.shot.alt}
              width={card.shot.width}
              height={card.shot.height}
              decoding="async"
              draggable={false}
              className="showcase-dialog-shot h-auto max-h-[52dvh] w-auto max-w-full rounded-[14px] object-contain ring-1 ring-white/[0.07] lg:max-h-[calc(100dvh-76px)]"
            />
          </div>

          <div
            className={cn(
              PANEL,
              "flex shrink-0 flex-col p-6 md:p-7 lg:w-[340px]",
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <p className="text-[14px] leading-[1.4] text-white/55">
                {card.use}
              </p>
              <button
                type="button"
                aria-label="Close"
                onClick={() => onChange(null)}
                className={cn(ROUND_BUTTON, FOCUS_RING, "-mt-1 -mr-1")}
              >
                <X className="size-4" strokeWidth={2} />
              </button>
            </div>
            <h3
              id={titleId}
              className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-[26px] font-medium leading-[1.2] tracking-[-0.01em] text-[#f9fbfa]"
            >
              {card.title}
              {card.badge ? (
                <span
                  className={cn(
                    BADGE,
                    "text-white/70 ring-1 ring-white/15 ring-inset",
                  )}
                >
                  {card.badge}
                </span>
              ) : null}
            </h3>
            <p
              id={bodyId}
              className="mt-3 text-pretty text-[15.5px] leading-[1.7] text-[#a3a5a4]"
            >
              {card.body}
            </p>
            <a
              href={card.docs}
              className={cn(
                FOCUS_RING,
                "group/docs mt-6 inline-flex h-10 items-center gap-1.5 self-start rounded-full bg-[#f7f9f8] pr-3.5 pl-4 text-[14.5px] font-medium text-[#0a0d0c] transition-colors hover:bg-white",
              )}
            >
              Read the docs
              <ArrowUpRight
                className="size-4 transition-transform duration-200 group-hover/docs:translate-x-0.5 group-hover/docs:-translate-y-0.5 motion-reduce:transition-none"
                strokeWidth={2}
              />
            </a>

            <div className="mt-8 flex items-center justify-between gap-3 lg:mt-auto lg:pt-8">
              <p className="text-[13px] text-[#6f7170] tabular-nums">
                {(index ?? 0) + 1} / {CARDS.length}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  aria-label="Previous feature"
                  onClick={() => step(-1)}
                  className={cn(ROUND_BUTTON, FOCUS_RING)}
                >
                  <ChevronLeft className="size-[18px]" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  aria-label="Next feature"
                  onClick={() => step(1)}
                  className={cn(ROUND_BUTTON, FOCUS_RING)}
                >
                  <ChevronRight className="size-[18px]" strokeWidth={1.75} />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
