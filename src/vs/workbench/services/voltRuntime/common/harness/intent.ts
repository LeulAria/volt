/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { modePolicy, VoltMode } from '../modes.js';
import { CapabilityGroup, ILaneBudget, laneDefinition, VoltLane } from './lanes.js';
import { detectRequestShape, IRequestShape } from './requestShape.js';
import { wantsStandingOrder as asksStandingOrder } from '../audit/standingOrders.js';

/**
 * Deterministic intent router. Runs on every send() in well under a millisecond and never calls
 * a model. It decides the lane, the capability groups the model may see, and the two hints the
 * context pack is allowed to inject (preview and web). A wrong guess is cheap: the model can
 * move up a lane with `request_capabilities`, so the router is tuned to under-grant.
 */
export interface IIntent {
	readonly lane: VoltLane;
	/** Why this lane was chosen. Logged with the run so routing is auditable. */
	readonly signals: readonly string[];
	readonly groups: readonly CapabilityGroup[];
	readonly budget: ILaneBudget;
	/** The user wants to see something running. Only then may the run-plan hint be injected. */
	readonly wantsPreview: boolean;
	/** The answer likely depends on information outside the workspace. */
	readonly wantsWeb: boolean;
	/** The request references the workspace (paths, mentions, "this repo"). */
	readonly referencesWorkspace: boolean;
	/** Build a UI from a reference image (a design file or an attached screenshot). */
	readonly matchesDesign?: boolean;
	/** Building, fixing or checking something a person sees in a browser (pages, forms, layout, flows). */
	readonly uiWork?: boolean;
	/** An open-ended change ("make it production ready", "harden", "refactor") that can alter what callers see. */
	readonly broadChange?: boolean;
	/** The request is about making tests pass or keeping them green. */
	readonly mentionsTests?: boolean;
	/** Design alternatives to pick from ("5 sidebar alternatives", "mock up three layouts"): mockups_render. */
	readonly wantsMockups?: boolean;
	/** The app's own screens shown back ("all the screens in light and dark"): screens_capture. */
	readonly wantsScreens?: boolean;
	/** Screens, flows or a design board to work on ("design the onboarding flow", "mobile screens", "figma"): canvas_render. */
	readonly wantsCanvas?: boolean;
	/** A document, deck or graphic to make ("make this proposal a polished PDF", "a pitch deck", "an Instagram post"): canvas_render pages. */
	readonly wantsDocument?: boolean;
	/** A sketch, diagram, brainstorm or notes on the whiteboard ("sketch out the architecture", "mind map"): scratch_draw. */
	readonly wantsScratch?: boolean;
	/** A document to read and keep that is not a project file ("write me a product spec", "draft a proposal"): note_write. */
	readonly wantsNote?: boolean;
	/** A native mobile app on the iOS Simulator or Android Emulator ("run the ios app", "on the simulator"): device_* tools. */
	readonly wantsDevice?: boolean;
	/** How they asked to be answered - form, completeness, lookup. Every lane reads this. */
	readonly shape: IRequestShape;
	/** Something long-running is involved: a server, a watcher, Docker. Managed terminals fit. */
	readonly wantsServices?: boolean;
	/** A job that runs a while and ends with a result (a benchmark, a build, a deploy, training): watch_job keeps the user posted. */
	readonly wantsLongJob?: boolean;
	/** The request names a time to act at: "in 5 minutes", "every hour", "ping me later". */
	readonly wantsTimer?: boolean;
	/** The request is about a video or a PDF (a clip, a reel, an mp4, a render): media_inspect shows the agent what is in it. */
	readonly wantsMedia?: boolean;
	/** A spreadsheet, deck, Word file or PDF to make, change or answer about: the office_* tools work on the file itself. */
	readonly wantsOffice?: boolean;
	/** A film, animation, rendered image, 3D scene or game made from code: the motion_* tools draw and check it. */
	readonly wantsMotion?: boolean;
	/** Work that goes through stages the user would follow: a video edit, a document or deck, a migration, a redesign. */
	readonly wantsStagedWork?: boolean;
	/** Something to do repeatedly, later, or each time something happens ("every 10 minutes", "remind me at 5"): manage_automations outlives the turn. */
	readonly wantsStandingOrder?: boolean;
	/** Committing, pushing, naming the branch or opening a pull request: Volt's commit review and branch naming. */
	readonly wantsGit?: boolean;
	/** IDE tools that fit the request (a failing test, slowness, an .http file, a container, a database): one hint line each. */
	readonly ideWork?: readonly IdeWork[];
	/** A greeting or acknowledgement ("hi", "thanks", "ok"): a few words, no question, nothing to look up or change. */
	readonly smallTalk?: boolean;
}

export type IdeWork = 'tests' | 'debug' | 'profile' | 'http' | 'docker' | 'db' | 'notebook' | 'rename';

export interface IIntentContext {
	/** A workspace folder is open. Without one there is nothing to edit or run. */
	readonly hasWorkspace?: boolean;
	/** Later turns in a coding conversation stay in the coding lanes. */
	readonly priorLane?: VoltLane;
	/** Attached files and images, by path or name. */
	readonly attachments?: readonly string[];
	/**
	 * What the chat's last request was for. A turn that only carries it on (Volt's restart after an error,
	 * "continue", "try again") names nothing itself and would lose the tools and standards the work needs.
	 */
	readonly prior?: { readonly wantsMotion?: boolean; readonly wantsOffice?: boolean };
}

/** A turn that goes on with the last request and says nothing of its own. */
const CARRIES_ON = /^(?:\[Volt\] (?:Volt restarted while you were working|Your previous run stopped part way)|(?:please )?(?:continue|carry on|go on|keep going|go ahead|proceed|try again|retry|resume|finish it|do it|yes|ok(?:ay)?)\b[^\n]{0,24}$)/i;

/**
 * What the chat's last real request was for, read from its messages: the request a restart or a "continue"
 * goes on with. From the messages and not from memory, so it holds after Volt itself restarted.
 */
export function priorWants(messages: readonly { readonly role: string; readonly content: string }[]): IIntentContext['prior'] {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === 'user' && !CARRIES_ON.test(message.content.trim())) {
			const wantsMotion = MOTION_INTENT.test(message.content), wantsOffice = OFFICE_INTENT.test(message.content);
			return wantsMotion || wantsOffice ? { wantsMotion, wantsOffice } : undefined;
		}
	}
	return undefined;
}

export const OFFICE_INTENT = /\.(?:xlsx|xlsm|xls|csv|pptx|ppt|docx|doc)\b|\b(?:excel|spreadsheets?|workbooks?|google sheets?|pivot tables?|powerpoint|pptx?|slide ?decks?|pitch decks?|google slides|speaker notes|word (?:doc(?:ument)?|file)|financial model)\b|\b(?:merge|split|highlight|annotate|fill|redact|watermark|rotate|edit|sign|change|update|comment on)\b[^.\n]{0,40}\bpdfs?\b|\.pdf\b/i;

export const MOTION_INTENT = /\b(?:carousels?|presentations? (?:for|about|on|of|deck|slides)|(?:make|create|build|design|prepare|write|draft|put together)\b[^.\n]{0,40}\b(?:presentations?|slides)|(?:slide|pitch|investor|sales|keynote|conference) ?decks?|keynote (?:slides|talk)|slides (?:for|about|on)|talk slides|reveal(?:\.| )?js|babylon(?:\.| )?js|(?:graphic|post|feed) (?:art|design)s?|x posts? (?:graphics?|art|images?|visuals?)|(?:continuous|swipeable|seamless|multi-image|(?:\d+|two|three|four|five|six)[- ](?:image|card|slide|picture|panel)s?)\b[^.\n]{0,24}\b(?:posts?|sets?|ads?|series)|(?:brand|ad|ads|advertising|marketing|launch|product|social|x|twitter|linkedin|instagram|facebook|meta|tiktok|email) campaigns?|\d+[- ]cards?\b[^.\n]{0,24}\bcampaigns?|(?:social|twitter|x|linkedin|instagram|facebook|meta) (?:cards?|posts?|ads?|graphics?|images?|banners?|creatives?)|(?:ad|advert|advertising|marketing|brand) (?:cards?|creatives?|graphics?|images?|visuals?|set)|brochures?|flyers?|leaflets?|one[- ]pagers?|posters? (?:for|of|about|series)|billboards?|infographics?|advertisements?|(?:brand|visual) identity|logo (?:for|design|exploration|concepts?|animation|reveal|presentation)|(?:design|draw)\b[^.\n]{0,40}\blogo|(?:design|draw|create|make|produce|generate)\b[^.\n]{0,40}\b(?:posters?|wallpapers?|cover art|album cover|book cover|artwork|ad creative)|(?:digital|generative|concept) art|mockups? of (?:the|our|my)|motion (?:design|graphics?)|kinetic type|(?:launch|promo|product|explainer|demo|teaser|sizzle|brand) (?:video|film|reel|clip)|(?:video|film) ads?|title sequence|animated (?:video|ad|explainer|logo|film|loop)|(?:make|create|build|render|produce|animate|design)\b[^.\n]{0,40}\b(?:video|animation|film|reel|movie|loop)|three\.?js|webgl|3d (?:scene|game|world|render|model|animation|website|product|film|landing|hero)|(?:3d|browser|web|racing|driving|flying|platform) game|(?:product|hero|studio) (?:shot|render|still|photo|picture|image|visual)s?|(?:product|3d|architectural) visuali[sz]ations?|visuali[sz]ations? of (?:a|an|the|our|my)\b|pack ?shots?|key visuals?|(?:\d+|two|three|four|five|six|several|some) (?:product )?(?:stills|renders)|render(?:ed)? (?:image|still|picture)s?)\b/i;

const BROAD_CHANGE = /\b(?:production[- ]ready|prod[- ]ready|harden|robust(?:ness)?|best practices|clean ?up|refactor|moderni[sz]e|overhaul|rearchitect|rewrite)\b/i;

const TESTS_REF = /\b(?:tests?|specs?|test suite|npm test|pytest|jest|vitest|mocha|unit tests?|failing|passing)\b/i;

const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|avif)\b/i;

/** Building or matching a UI, as opposed to describing or editing an image. */
const DESIGN_VERB = /\b(?:build|implement|recreate|replicate|reproduce|clone|match|copy|code up|turn .{0,30} into|make (?:it|this|a page|the page) (?:look|match))/i;

const CODING_VERBS = /\b(fix|add|implement|refactor|rename|create|update|remove|delete|write|build|migrate|install|run|test|debug|deploy|change|make|edit|move|replace|convert|generate|set ?up|configure|wire|hook up|extract|inline|split|merge|clean ?up|optimi[sz]e|speed up|improve|rewrite|port|upgrade|bump|revert|patch|scaffold|bootstrap|integrate|connect|enable|disable|introduce|drop|swap|style|restyle|redesign|polish|animate|center|align|resize|format|lint|type-?check|compile|bundle|ship|release|publish)\b/i;

const SMALL_CHANGE = /\b(rename|typo|comment|log(ging)? (line|statement)|console\.log|bump|version|one[- ]liner|quick|small|tiny|minor|import|unused|semicolon|indent|whitespace|trailing|spacing|color|colour|padding|margin|label|copy|text|string|wording|placeholder|tooltip|default value|constant|flag|toggle)\b/i;

const MISSION_MARKERS = /\b(entire|whole|end[- ]to[- ]end|from scratch|full(y)?|complete(ly)?|production[- ]ready|all (of )?the|every|migrate .{0,40}\bto\b|rewrite .{0,30}\bin\b|multi[- ]step|roadmap|milestones?|phases?|mission)\b/i;

const QUESTION_START = /^(how (much|many|do(es)?|is|are|can|could|would|should|to|long|far|old)|what('s| is| are| does| do| was| were| would| should| about)|who|when|where|why|which|is|are|does|do|can|could|should|would|will|did|explain|tell me|define|describe|compare|difference between|summari[sz]e|meaning of|translate|calculate|estimate|recommend|suggest|any idea|thoughts on|opinion on)\b/i;

/** Smashed questions ("whatistheproject") still start with a question stem. */
const QUESTION_STEM = /^(how|what|who|when|where|why|which|is|are|does|do|can|could|should|would|will|did|explain|tell)/i;

/** "whatistheproject" / "thisrepo" still name the workspace. */
const SMASHED_WORKSPACE = /(this|the|our|my)?(project|repo|repository|codebase|workspace)\b/i;

const HOW_TO = /^(how (do|to|can|would|should|might) (i|we|you|one)?\b|what('s| is) the (best|right|proper|idiomatic) way|should i|is it (possible|better|ok|okay) to|where (do|should|would) (i|we))/i;

const WEB_MARKERS = /\b(price|prices|pricing|cost|costs|how much|latest|news|today|current|currently|release date|released|version of|docs? for|documentation|search (the )?web|look ?up|google|weather|stock|exchange rate|population|capital of|who (is|was)|when (did|was|is)|in (the )?(uae|usa|uk|eu|india|china|japan|dubai|abu dhabi)|\b\d{4}\b (model|edition)|specs?|specifications|review(s)? of|vs\.?|versus|compare .{0,30} (and|vs|to))\b/i;

const URL_RE = /https?:\/\/\S+/i;

const PATH_RE = /(^|[\s"'`(])((\.{1,2}|~)?\/?[\w.-]+\/[\w./-]+|[\w-]+\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|css|scss|less|html|vue|svelte|json|ya?ml|toml|md|sql|sh|zsh|txt|env|lock))\b/i;

const MENTION_RE = /(^|\s)@[\w./-]+/;

/**
 * Code named in prose: a `backticked` identifier, a camelCase name (`assertTransition`), a
 * PascalCase name with a code suffix or three or more humps (`FolioService`, `NightAuditService`),
 * a snake_case name (`max_occupancy`) or a member (`rooms.id`, `ReservationService.cancel`). In a
 * workspace that is a question about the project: benchmarks saw "which methods call
 * `assertTransition`?" routed as a web lookup ("search and fetch primary sources") with no hint
 * of the code index. Brand names (iPhone, YouTube, PlayStation) do not count.
 */
const CODE_IDENTIFIER = /`[A-Za-z_$][\w$]*(?:[.:#][\w$]+)*(?:\(\))?`|\b[a-z]{2,}(?:[A-Z][a-z0-9]+)+\b|\b(?:[A-Z][a-z0-9]+)+(?:Service|Module|Controller|Provider|Repository|Gateway|Adapter|Listener|Handler|Factory|Manager|Store|Client|Dto|DTO|Entity|Schema|Component|Hook|Context|Props|Guard|Pipe|Middleware|Resolver|Worker|Queue|Event|Command|Query|Interface|Impl|Helper|Config|Options|Error|Exception)\b|\b(?:[A-Z][a-z0-9]+){3,}\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[A-Za-z_]\w+\.(?!(?:js|ts|io|com|org|net|dev|app|ai|md|py|co|uk|me|sh|json|html|css)\b)[a-z_]\w+\b/;

/** Tests named only to leave them out ("non-test files", "ignore *.spec.ts"): not a request about tests. */
const EXCLUDED_TESTS = /\bnon-?tests?\b|\b(?:ignor(?:e|ing)|exclud(?:e|ing)|except|without|skip(?:ping)?|other than|not)\s+(?:the\s+|any\s+)?(?:tests?|specs?)(?:\s+files)?\b|\*\.(?:spec|test|e2e-spec)\.[jt]sx?\b/gi;

const WORKSPACE_REF = /\b(this|the|our|my) (repo|repository|code ?base|project|app|application|file|function|class|component|module|package|service|folder|directory|workspace|test|tests|branch|pr|pull request)\b|\bin (here|the code)\b/i;

/**
 * The user wants to see the running thing. Pronouns ("it", "this") only count after a visual
 * verb ("show me it", "open this"): "check it with a simulation" or "run this repo's tests" is not a preview.
 */
/** Long-running things: containers, servers, watchers, daemons. */
/** "commit this", "push it", "raise a PR", "rename the branch": the commit review and branch naming apply. */
const GIT_INTENT = /\b(?:commit(?:s|ting)?|push(?:ed|ing)?|pull request|(?:raise|open|create|make|send) (?:a |the )?pr|pr to|(?:re)?name (?:the |this |my )?branch|branch name)\b/i;
const LONG_JOB_INTENT = /\b(?:bench(?:mark)?(?:s|ing)?|perf(?:ormance)? (?:tests?|runs?)|load tests?|stress tests?|train(?:ing)? (?:the |a )?(?:model|run)|fine-?tun(?:e|ing)|backfill|deploy(?:ment|ing)?|ci (?:runs?|pipeline|jobs?)|(?:release|production|prod|ios|android|docker|xcode|gradle) builds?|build (?:the |a )?(?:ios|android|release|docker|image|ipa|apk)|full (?:test )?suite|long[- ]running|in the background|overnight|crawl(?:er|ing)?|scrap(?:e|er|ing)|(?:render|export|encode|transcode) (?:the |a )?video)\b/i;
/** A time to act at: "in 5 minutes", "after an hour", "every 10 min", "hourly", "remind me", "check back later". */
const TIMER_INTENT = /\b(?:in|after|every|each|for)\s+(?:\d+(?:\.\d+)?|an?|one|two|three|five|ten|fifteen|twenty|thirty|a few|a couple of)\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b|\b(?:hourly|every hour|each hour|every minute|remind me|ping (?:me|this|the)|check (?:back|again|in) (?:in|later|on)|(?:set|start|use) (?:an? |the )?(?:timer|interval|timeout|countdown|reminder)|timer|periodically|at intervals?|keep (?:checking|an eye)|come back (?:in|to (?:it|this)|later))\b/i;
/** "edit this video", "make a pdf report", "migrate the database": work with stages worth showing. */
/** A video or a PDF is the subject: "trim this clip", "the reel", "out.mp4", "export the PDF", "the final render". */
const MEDIA_INTENT = /\b(?:videos?|clips?|reels?|footage|screen recordings?|pdfs?|final render|render(?:ed|s)? (?:output|file|frames?))\b|\.(?:mp4|mov|webm|m4v|mkv|pdf)\b|\b(?:mp4|mov|webm)s?\b/i;
const STAGED_WORK_INTENT = /\b(?:(?:edit|cut|make|create|produce|render|generate|design|redesign|build|write)\b[^.?!]{0,40}\b(?:video|reel|clip|promo|trailer|animation|pdf|document|report|proposal|deck|slides?|presentation|brochure|magazine|landing page|website)|migrat(?:e|ion|ing)|refactor(?:ing)? (?:the |all |every )|step by step|end to end|whole (?:flow|pipeline|workflow))\b/i;
const SERVICE_INTENT = /\b(?:docker|compose|container|kubernetes|k8s|dev ?server|web ?server|(?:start|run|launch|boot|restart|spin up)\b[^.?!]{0,30}\b(?:server|service|api|backend|database|db|redis|postgres|mongo|stack|worker|queue|app)|watch mode|watcher|hot reload|localhost:\d+)\b/i;
const PREVIEW_INTENT = /\b(?:preview|open|show|see|view|look at)\b[^.?!]{0,40}\b(?:app|site|website|page|server|project|frontend|front-end|ui|it|this|the (?:thing|result|game|demo)|in (?:the |a )?browser|locally|on localhost)\b|\b(?:run|start|launch|serve|spin up|boot)\b[^.?!]{0,30}\b(?:app|site|website|page|(?:dev |web |http )?server|frontend|front-end|ui|game|demo|locally|on localhost|in (?:the |a )?browser)\b|\b(?:check|test)\b[^.?!]{0,30}\b(?:in (?:the |a )?browser|on localhost|the (?:ui|page|site|website|frontend))\b|\b(?:dev server|localhost|live preview|hot reload|in the browser|show me (?:the|what|how it looks))\b|\bmake it (?:run|work)\b|\bcan i see\b|\blet'?s see it\b/i;

/**
 * Requests an IDE tool answers better than a shell command. Agents picked those tools 1 run in 13
 * (2026-11-12 test pass, round 1): they ran `npm test`, `curl` and `sqlite3`, and natural questions
 * ("why does the container keep restarting?") went to the chat lane, which got no IDE guide at all.
 * A code question that only mentions tests or a database ("each non-test implementation ... passes
 * it into runCommand", "renamed in the database schema") is not that work: the verbs are words, not
 * prefixes, "non-test"/"test-only" are not tests, and a database's schema or columns are code.
 */
const IDE_WORK: readonly (readonly [IdeWork, RegExp])[] = [
	['tests', /(?<![-\w])(?:tests?|specs?|test suite|vitest|jest|pytest|mocha)\b(?!-)[^.?!]{0,60}\b(?:fail(?:s|ed|ing|ures?)?|break(?:s|ing)?|broken|red|pass(?:es|ed|ing)?|run(?:s|ning)?)\b|\b(?:fail(?:s|ed|ing)?|run|rerun)\b[^.?!]{0,40}(?<![-\w])(?:tests?|specs?|test suite)\b(?!-)/i],
	['debug', /\b(?:debug(?:ger|ging)?|breakpoints?|step (?:through|into|over)|runtime values?|(?:inspect|watch) (?:the )?(?:values?|variables?|state|locals))\b/i],
	['profile', /\b(?:slow(?:ness|er|est)?|too long|takes? (?:so |too |very )?long|profil(?:er|ing)|profile (?:it|this|that|the (?:script|app|code|function|server|query|build))|(?:cpu|heap|memory) profiles?|hot ?spots?|bottlenecks?|cpu (?:time|usage)|memory (?:leak|usage)|(?:speed|perf(?:ormance)?) (?:issue|problem)s?)\b/i],
	['http', /\.(?:http|rest)\b|\bhttp (?:requests?|client)\b|\bcurl\b|\bpostman\b|\b(?:api|request|postman) collections?\b|\b(?:openapi|swagger)\b|\b(?:get|post|put|patch|delete) (?:request|to|https?:\/\/)|\b(?:call|hit|request|query|send|log ?in to|test)\b[^.?!]{0,40}\b(?:endpoints?|(?:local |the )?api)\b/i],
	['docker', /\b(?:docker|containers?|docker-compose|compose (?:file|service|stack))\b/i],
	['db', /\.(?:db|sqlite3?|db3)\b|\b(?:sqlite|postgres(?:ql)?|mysql|database|sql quer(?:y|ies))\b(?!\s+(?:schemas?|migrations?|columns?|models?|types?|layer|code|clients?|drivers?))/i],
	['notebook', /\.ipynb\b|\b(?:jupyter|notebook)\b/i],
	// A path's dots ("in src/cart.ts to lineAmount") do not end the sentence.
	['rename', /\brename\b(?:[^.?!]|\.(?=\w)){0,60}\b(?:to|as|everywhere|across)\b/i],
];

/** Node's own test runner, which the volt tests tool does not run (agents tried the tool first, then the shell). */
const UNCOVERED_TEST_RUNNER = /\bnode(?::test\b| --test\b)/i;
const COVERED_TEST_RUNNER = /\b(?:vitest|jest|mocha|pytest|go test|cargo test)\b/i;

const CODE_FENCE = /```/;

/** Parts of a UI that alternatives are asked for. */
const UI_NOUN = '(?:side ?bar|nav ?bar|nav(?:igation)?|header|footer|page|screen|ui|ux|layout|button|card|form|modal|dialog|menu|hero|landing|dashboard|component|widget|design|logo|icon|theme|palette|onboarding|empty state|table|chart|list|tabs?|toolbar|banner|pricing|profile|settings|log ?in|sign ?(?:in|up)|checkout|home ?page|website|site|app|style|look)';
const MOCKUP_INTENT = new RegExp(`\\bmock[- ]?ups?\\b|\\bwire ?frames?\\b|\\b${UI_NOUN}s? (?:alternatives?|variations?|variants?|options|ideas|concepts|directions|versions|designs|explorations)\\b|\\b(?:alternatives?|variations?|variants?|options|ideas|concepts|directions|versions|designs|explorations) (?:for|of) (?:the |our |my |a |an |this )?[\\w -]{0,30}?${UI_NOUN}\\b|\\bdesign (?:alternatives?|options|ideas|directions|concepts)\\b`, 'i');
/** Designing several screens, a flow or a board: the design canvas. */
const CANVAS_INTENT = /\b(?:design canvas|figma|(?:user|screen|ux) flows?|(?:design|mock ?up|prototype|sketch|wireframe)\b[^.?!]{0,40}\b(?:screens|flows?|(?:mobile|ios|android|iphone) app|website|landing page|prototype)|(?:mobile|ios|android|iphone|ipad|tablet|app) (?:screens|ui|design|mockups?|prototype)|clickable prototype|screen designs?|responsive (?:design|layouts?|previews?)|(?:phone|tablet|desktop) (?:and|&|\/) (?:phone|tablet|desktop))\b/i;
/**
 * Ordinary (non-code) work made as pages: a PDF, a proposal, a deck, a poster, a post. A verb that
 * makes or reworks it must come first, so "read this pdf" or "the report says" stay questions.
 */
const DOCUMENT_INTENT = /\b(?:make|create|design|generate|build|draft|produce|turn|redo|redesign|polish|prepare|lay ?out|typeset|export)\b[^.?!]{0,60}\b(?:pdfs?|proposals?|brochures?|one-?pagers?|(?:pitch |slide |sales )?decks?|slides|slideshows?|presentations?|posters?|flyers?|leaflets?|invoices?|r[e\u00e9]sum[e\u00e9]s?|cvs?|certificates?|infographics?|illustrations?|(?:social(?: media)?|instagram|linkedin|twitter|x) posts?|e-?books?|magazines?|newsletters?|case stud(?:y|ies)|white ?papers?|handouts?|(?:pdf|annual|board|investor|design(?:ed)?) reports?|(?:printable|print) (?:pages?|documents?))\b/i;
/**
 * A sketch, a diagram, a brainstorm or notes on Volt's whiteboard: the Scratch board. "On the
 * board" alone is game code (chess pieces) or a Trello board, so only "my/our board" counts.
 */
const SCRATCH_INTENT = /\b(?:white ?boards?|scratch ?boards?|on(?:to)? (?:my|our) board|sketch (?:out|up)\b|sketch(?: (?:me|us))?(?: (?:a|an|the|our|my))?(?: quick| rough| simple)? (?:diagram|flow ?chart|flow|architecture|plan|system design|map|overview)s?|mind ?maps?|sticky notes?|post-?it notes?|brainstorm(?:ing)?\b[^.?!]{0,40}\b(?:board|visually|sticky|notes|map|diagram))\b/i;
/**
 * A document for the user to read and keep ("write me a product spec", "draft a proposal for the
 * client", "put it in a note"). Not a file of the project: "the spec file", "spec.ts", "a spec test"
 * and "write a script" (code) are left alone.
 */
const NOTE_INTENT = /\b(?:write|draft|prepare|compose|put together|create|make|give me|need)\b[^.?!\n]{0,60}?\b(?:(?:product|tech(?:nical)?|design|feature|script|project|business|marketing|research)\s+)?(?:specs?|specification|prd|proposal|(?:product |creative |project )brief|one[- ]pager|memo|essay|article|blog post|white ?paper|business plan|pitch|cover letter|speech|(?:video|talk|podcast|youtube|demo|sales|call) script|script for (?:a|the|my|our) (?:video|talk|podcast|demo|call|presentation)|case study|press release|newsletter|design doc|rfc|report|write-?up)\b(?![./_-]\w|\s+(?:files?|tests?|suites?|helpers?)\b)|\b(?:in|into|to|as) (?:a|my|the|our) notes?\b|\bnotes? (?:page|doc|document)\b/i;
/**
 * A native mobile app on a simulator or emulator. Bare "simulator", "emulator" and "device" are
 * ordinary code words (a physics simulator, a terminal emulator, a device driver), so each needs
 * mobile or app context.
 */
const DEVICE_INTENT = /\b(?:(?:ios|iphone|ipad|xcode|android|apple) (?:simulators?|emulators?)|(?:on|in|into|to|with|using) (?:the|a|an|my) (?:simulator|emulator)|(?:boot|open|launch|start|run)(?: up)? (?:the|a|an) (?:simulator|emulator)|(?:ios|android|iphone|ipad|react native|expo|flutter|swiftui) app\b[^.?!]{0,40}\b(?:run|runs|running|test|open|launch|start|install|try|check)|(?:run|test|open|launch|start|install|try|check|debug)\b[^.?!]{0,40}\b(?:ios|android|iphone|ipad|react native|expo|flutter|swiftui) app|(?:run|test|try|open|launch|install|check|see|show)\b[^.?!]{0,40}\bon (?:my|the|a|an) (?:phone|iphone|ipad|android(?: phone| device)?|pixel|(?:test|physical|real) device))\b/i;
/** How the composer writes a picked `/name` skill into the prompt: `[/scratch skill]`. */
const SURFACE_SKILL_TAG = /\[\/(scratch|canvas|browser|device) skill\]/gi;
const SCREENS_INTENT = /\b(?:(?:all|every|each) (?:of )?(?:the |our |my )?(?:app'?s? |current |existing |mobile |web )?(?:screens|pages|views)|(?:current|existing|app'?s?|mobile) screens|screen ?shots? of (?:all|every|each|the)|inspect (?:the |our |my )?(?:app|ui|screens|pages|mobile)|(?:light|dark) (?:and|&|\/) (?:light|dark)(?: (?:mode|theme)s?)?)\b/i;
/** Web UI work: something rendered in a browser that an agent should check there, not only in code. */
/** Asking for an explanation as a picture ("explain visually", "show me visually", "visually compare"). */
const VISUAL_EXPLANATION = /\b(?:explain|show|teach|illustrate|walk (?:me|us) through|help (?:me|us) understand|break down)\b[^.?!]{0,80}?\bvisual(?:ly)?\b|\bvisual(?:ly)?\s+(?:explain|show|illustrate|compare|break down)\b/gi;
const UI_WORK = /\b(?:buttons?|click(?:ing|s)?|pages?|layout|ui|ux|css|styles?|styling|responsive|mobile|phones?|tablet|viewport|overflow|scroll(?:s|ing)? sideways|horizontal scroll|forms?|modal|dialog|dropdown|navbar|nav ?bar|header|footer|widget|component|frontend|front-end|accessib\w*|a11y|contrast|screen ?reader|dark mode|prototype|mock ?ups?|draft|landing page|html|in the browser|e2e|end[- ]to[- ]end|user flow|sign ?up|log ?in|checkout|loading state|empty state|error state|renders?|visual(?:ly)?)\b/i;

/** At most this many words, with no question and nothing to look up, is small talk (see `IIntent.smallTalk`). */
const SMALL_TALK_WORDS = 3;

export function classifyIntent(text: string, mode: VoltMode, context: IIntentContext = {}): IIntent {
	const raw = text.trim();
	const signals: string[] = [];
	const lower = raw.toLowerCase();
	const hasWorkspace = context.hasWorkspace !== false;

	const slashMission = /^\/mission\b/i.test(raw);
	const slashFast = /^\/(fast|quick)\b/i.test(raw);
	const slashChat = /^\/(ask|chat|q)\b/i.test(raw);

	const hasUrl = URL_RE.test(raw);
	const hasPath = PATH_RE.test(raw);
	const hasMention = MENTION_RE.test(raw);
	const hasFence = CODE_FENCE.test(raw);
	const smashedQuestion = !raw.includes(' ') && QUESTION_STEM.test(raw);
	const questionShape = QUESTION_START.test(raw) || raw.endsWith('?') || smashedQuestion;
	const namesCode = hasWorkspace && CODE_IDENTIFIER.test(raw);
	const referencesWorkspace = hasPath || hasMention || hasFence || WORKSPACE_REF.test(raw) || (questionShape && SMASHED_WORKSPACE.test(raw)) || namesCode;
	const codingVerb = CODING_VERBS.test(raw);
	const sentences = raw.split(/[.!?]+\s|\n+/).filter(s => s.trim().length > 0).length;
	const words = raw.split(/\s+/).filter(Boolean).length;
	const conjunctions = (lower.match(/\b(and|then|also|plus|as well as|after that)\b/g) ?? []).length;
	const bullets = (raw.match(/^\s*([-*\u2022]|\d+[.)])\s+/gm) ?? []).length;

	if (hasUrl) { signals.push('url'); }
	if (hasPath) { signals.push('path'); }
	if (hasMention) { signals.push('mention'); }
	if (hasFence) { signals.push('code-fence'); }
	if (referencesWorkspace && !hasPath && !hasMention && !hasFence) { signals.push(namesCode && !WORKSPACE_REF.test(raw) ? 'code-identifier' : 'workspace-ref'); }
	if (codingVerb) { signals.push('coding-verb'); }
	if (questionShape) { signals.push('question'); }

	const shape = detectRequestShape(raw, { referencesWorkspace, coding: codingVerb });
	const wantsWeb = hasUrl || shape.lookup || (WEB_MARKERS.test(raw) && !referencesWorkspace) || (questionShape && !referencesWorkspace && !codingVerb && shape.lookup);
	if (wantsWeb) { signals.push('web'); }
	if (shape.form === 'table' || shape.form === 'list') { signals.push(shape.form); }
	if (shape.enumerate) { signals.push('enumerate'); }

	const wantsPreview = hasWorkspace && PREVIEW_INTENT.test(raw) && !(questionShape && !codingVerb && !referencesWorkspace);
	if (wantsPreview) { signals.push('preview'); }
	const wantsServices = wantsPreview || SERVICE_INTENT.test(raw);
	if (wantsServices) { signals.push('services'); }
	const wantsLongJob = hasWorkspace && LONG_JOB_INTENT.test(raw);
	if (wantsLongJob) { signals.push('long-job'); }
	const wantsTimer = TIMER_INTENT.test(raw);
	if (wantsTimer) { signals.push('timer'); }
	const wantsMedia = MEDIA_INTENT.test(raw);
	if (wantsMedia) { signals.push('media'); }
	const wantsStagedWork = STAGED_WORK_INTENT.test(raw);
	if (wantsStagedWork) { signals.push('staged-work'); }
	const wantsStandingOrder = asksStandingOrder(raw);
	if (wantsStandingOrder) { signals.push('standing-order'); }
	const wantsGit = hasWorkspace && GIT_INTENT.test(raw);
	if (wantsGit) { signals.push('git'); }

	const matchesDesign = hasWorkspace && mode !== 'ask' && DESIGN_VERB.test(raw)
		&& (IMAGE_FILE.test(raw) || (context.attachments ?? []).some(name => IMAGE_FILE.test(name)));
	if (matchesDesign) { signals.push('design-reference'); }

	// A picked surface skill forces that surface, whatever the words say.
	const surfaceSkills = new Set([...raw.matchAll(SURFACE_SKILL_TAG)].map(match => match[1].toLowerCase()));
	const browserSkill = surfaceSkills.has('browser');
	if (browserSkill) { signals.push('skill-browser'); }

	// "Explain visually how rebase works" asks for a picture, not for UI work: only the rest of the message counts.
	const uiWork = hasWorkspace && (wantsPreview || matchesDesign || browserSkill || UI_WORK.test(raw.replace(VISUAL_EXPLANATION, ' ')));
	if (uiWork) { signals.push('ui'); }

	const broadChange = hasWorkspace && mode !== 'ask' && mode !== 'plan' && BROAD_CHANGE.test(raw);
	if (broadChange) { signals.push('broad-change'); }

	const mentionsTests = hasWorkspace && mode !== 'ask' && mode !== 'plan' && TESTS_REF.test(raw.replace(EXCLUDED_TESTS, ' '));
	if (mentionsTests) { signals.push('tests'); }

	const wantsMockups = MOCKUP_INTENT.test(raw);
	if (wantsMockups) { signals.push('mockups'); }
	const wantsScreens = SCREENS_INTENT.test(raw);
	if (wantsScreens) { signals.push('screens'); }
	const wantsDocument = DOCUMENT_INTENT.test(raw);
	if (wantsDocument) { signals.push('document'); }
	const wantsCanvas = surfaceSkills.has('canvas') || CANVAS_INTENT.test(raw) || wantsDocument;
	if (wantsCanvas) { signals.push('canvas'); }
	const wantsScratch = surfaceSkills.has('scratch') || SCRATCH_INTENT.test(raw);
	if (wantsScratch) { signals.push('scratch'); }
	const wantsNote = NOTE_INTENT.test(raw);
	if (wantsNote) { signals.push('note'); }
	const carried = CARRIES_ON.test(raw.trim()) ? context.prior : undefined;
	const wantsOffice = OFFICE_INTENT.test(raw) || !!carried?.wantsOffice;
	if (wantsOffice) { signals.push('office'); }
	const wantsMotion = MOTION_INTENT.test(raw) || !!carried?.wantsMotion;
	if (wantsMotion) { signals.push('motion'); }
	const wantsDevice = surfaceSkills.has('device') || DEVICE_INTENT.test(raw);
	if (wantsDevice) { signals.push('device'); }

	// Questions (and Ask/Plan mode) do not rename anything, whatever they mention.
	// Node's own runner (node --test) is not the tests tool's: no hint that sends the agent there first.
	const ideWork = hasWorkspace ? IDE_WORK.filter(([kind, pattern]) => pattern.test(raw)
		&& !(kind === 'rename' && (questionShape || mode === 'ask' || mode === 'plan'))
		&& !(kind === 'tests' && UNCOVERED_TEST_RUNNER.test(raw) && !COVERED_TEST_RUNNER.test(raw))).map(([kind]) => kind) : [];
	if (ideWork.length) { signals.push(`ide:${ideWork.join(',')}`); }

	let lane: VoltLane;

	if (slashMission || mode === 'multitask') {
		lane = 'mission';
		signals.push(slashMission ? 'slash-mission' : 'mode-multitask');
	} else if (slashChat || mode === 'ask') {
		lane = 'chat';
		signals.push(slashChat ? 'slash-chat' : 'mode-ask');
	} else if (slashFast) {
		lane = 'fast';
		signals.push('slash-fast');
	} else if (!hasWorkspace) {
		// Nothing to edit or run; the best we can do is answer.
		lane = 'chat';
		signals.push('no-workspace');
	} else if (isMission(raw, { codingVerb, conjunctions, bullets, sentences, words })) {
		lane = 'mission';
	} else if (questionShape && !codingVerb && !wantsPreview) {
		// "how much is X", "what does this function do", "explain the auth flow"
		lane = 'chat';
		signals.push(referencesWorkspace ? 'question-about-workspace' : 'plain-question');
	} else if (HOW_TO.test(raw) && !wantsPreview) {
		// "how do I add a route here" wants an explanation, not an edit.
		lane = 'chat';
		signals.push('how-to-question');
	} else if (!codingVerb && !referencesWorkspace && !wantsPreview && context.priorLane !== 'agent' && context.priorLane !== 'mission') {
		// Statements with no coding verb and no workspace anchor ("thanks", "nissan kicks uae price")
		lane = 'chat';
		signals.push('no-coding-signal');
		if (words <= SMALL_TALK_WORDS && !questionShape && !hasUrl && !wantsWeb && !shape.lookup) {
			signals.push('small-talk');
		}
	} else if (!wantsPreview && !mentionsTests && isFast(raw, { codingVerb, sentences, words, hasPath, conjunctions, bullets })) {
		lane = 'fast';
	} else {
		lane = 'agent';
		signals.push('default-agent');
	}

	// "5 sidebar alternatives" has no coding verb, but it is work on the project shown as a gallery,
	// not a question to answer in prose. The same holds for a board, a device or a picked /browser.
	if (lane === 'chat' && (wantsMockups || wantsScreens || wantsCanvas || wantsScratch || wantsNote || wantsDevice || browserSkill) && hasWorkspace && mode !== 'ask' && !slashChat) {
		lane = 'agent';
		signals.push('gallery');
	}

	// Follow-ups inside a running coding conversation should not drop to chat just because the
	// user typed a short question ("does it compile?") - keep the coding lane so tools stay.
	if (lane === 'chat' && (context.priorLane === 'agent' || context.priorLane === 'mission') && (referencesWorkspace || wantsPreview) && mode !== 'ask') {
		lane = context.priorLane;
		signals.push('sticky-prior-lane');
	}

	const definition = laneDefinition(lane);
	let groups = filterGroupsByMode(definition.groups, mode);
	if ((wantsWeb || shape.lookup) && !groups.includes('web')) {
		groups = filterGroupsByMode([...groups, 'web'], mode);
	}
	const budget = shape.lookup
		? {
			maxToolCalls: Math.max(definition.budget.maxToolCalls, 24),
			maxModelCalls: Math.max(definition.budget.maxModelCalls, 12),
		}
		: definition.budget;

	return {
		lane,
		signals,
		groups,
		budget,
		wantsPreview,
		wantsWeb,
		referencesWorkspace,
		...(matchesDesign ? { matchesDesign } : {}),
		...(uiWork ? { uiWork } : {}),
		...(broadChange ? { broadChange } : {}),
		...(mentionsTests ? { mentionsTests } : {}),
		...(wantsMockups ? { wantsMockups } : {}),
		...(wantsScreens ? { wantsScreens } : {}),
		...(wantsCanvas ? { wantsCanvas } : {}),
		...(wantsDocument ? { wantsDocument } : {}),
		...(wantsScratch ? { wantsScratch } : {}),
		...(wantsNote ? { wantsNote } : {}),
		...(wantsOffice ? { wantsOffice } : {}),
		...(wantsMotion ? { wantsMotion } : {}),
		...(wantsDevice ? { wantsDevice } : {}),
		...(wantsServices ? { wantsServices } : {}),
		...(wantsLongJob ? { wantsLongJob } : {}),
		...(wantsTimer ? { wantsTimer } : {}),
		...(wantsMedia ? { wantsMedia } : {}),
		...(wantsStagedWork ? { wantsStagedWork } : {}),
		...(wantsStandingOrder ? { wantsStandingOrder } : {}),
		...(wantsGit ? { wantsGit } : {}),
		...(ideWork.length ? { ideWork } : {}),
		...(lane === 'chat' && signals.includes('small-talk') ? { smallTalk: true } : {}),
		shape,
	};
}

interface IShapeSignals {
	codingVerb: boolean;
	conjunctions: number;
	bullets: number;
	sentences: number;
	words: number;
}

function isMission(raw: string, s: IShapeSignals): boolean {
	if (!s.codingVerb) {
		return false;
	}
	const markers = MISSION_MARKERS.test(raw);
	const verbCount = (raw.match(new RegExp(CODING_VERBS.source, 'gi')) ?? []).length;
	// Several deliverables in one breath, a bulleted spec, or an explicit "entire/end-to-end" scope.
	if (s.bullets >= 3 && verbCount >= 2) {
		return true;
	}
	if (verbCount >= 3 && s.conjunctions >= 3) {
		return true;
	}
	if (markers && (verbCount >= 2 || s.words > 60)) {
		return true;
	}
	return s.words > 180 && verbCount >= 2;
}

function isFast(raw: string, s: { codingVerb: boolean; sentences: number; words: number; hasPath: boolean; conjunctions: number; bullets: number }): boolean {
	if (!s.codingVerb || s.bullets > 0) {
		return false;
	}
	if (s.sentences > 2 || s.words > 28 || s.conjunctions > 1) {
		return false;
	}
	// Named target plus a small-change word, or a very short imperative on a path.
	return SMALL_CHANGE.test(raw) || (s.hasPath && s.words <= 14);
}

/** Mode policy can only tighten the lane, never widen it. */
export function filterGroupsByMode(groups: readonly CapabilityGroup[], mode: VoltMode): CapabilityGroup[] {
	const policy = modePolicy(mode);
	return groups.filter(group => {
		if (group === 'edit') {
			return policy.allowWrites;
		}
		if (group === 'shell') {
			return policy.allowTerminal;
		}
		if (group === 'mcp') {
			return policy.allowMcp;
		}
		if (group === 'agents') {
			return policy.allowWrites;
		}
		return true;
	});
}

/** `request_capabilities` may add groups the current mode still allows. */
export function mergeGrantedGroups(
	current: readonly CapabilityGroup[],
	requested: readonly CapabilityGroup[],
	mode: VoltMode,
): CapabilityGroup[] {
	return filterGroupsByMode([...new Set([...current, ...requested])], mode);
}
