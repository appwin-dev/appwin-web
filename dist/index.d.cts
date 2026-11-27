/**
 * Small persistent store, scoped to one App ID.
 *
 * Everything here is wrapped in try/catch and falls back to memory, because
 * `localStorage` is not optional-but-usually-there: Safari in private mode
 * throws on write, embedded webviews disable it outright, and a visitor can
 * block site data. A support widget that throws on load because it could not
 * remember a device id would be worse than one that forgets.
 *
 * The cost of the fallback is honest and bounded: the visitor is anonymous
 * again on the next page load, exactly as if they had cleared their data.
 */
interface AppwinStorage {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
}

/** What the server stores on `devices` for a browser visitor. */
interface DeviceInfo {
    deviceId: string;
    platform: 'web';
    /** Browser name and version, best effort. Shown to the agent in the inbox. */
    model?: string;
    /** Operating system, best effort. */
    os?: string;
    /** Page language, used to pick the customer's language when unknown. */
    language?: string;
}

interface HttpRequest {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    path: string;
    /** Serialised as JSON, except a `FormData` which goes out as multipart. Absent for GET. */
    body?: unknown;
    /** Bearer token, when the route needs one. */
    token?: string | null;
    /** Extra headers, e.g. `X-Appwin-App-Id` on the unauthenticated init call. */
    headers?: Record<string, string>;
    signal?: AbortSignal;
    /** Lets the request outlive the page, for data sent as the visitor leaves. Body must stay under 64 KB. */
    keepalive?: boolean;
    query?: Record<string, string | number | undefined>;
    /** The browser cache mode; `'no-cache'` revalidates with the server's ETag. */
    cache?: RequestCache;
}

/**
 * What the studio knows about its user, shown to its agents next to the
 * conversation. Every field is optional, and an omitted one is left untouched
 * server side: sending `{ plan: 'pro' }` does not erase the email.
 */
interface AppwinUserAttributes {
    email?: string;
    name?: string;
    avatarUrl?: string;
    /** BCP 47 tag, e.g. `fr-FR`. */
    language?: string;
    /** IANA zone, e.g. `Europe/Paris`. */
    timezone?: string;
    location?: string;
    plan?: string;
    /**
     * Audience properties declared in the dashboard, e.g. `{ favorite_team: 'psg' }`.
     * Keys are snake_case (`^[a-z][a-z0-9_]{0,63}$`), values 1 to 200 characters,
     * at most 50 per call. Keys not sent are left untouched.
     */
    customAttributes?: Record<string, string>;
}
interface SessionOptions {
    appId: string;
    baseUrl: string;
    storage: AppwinStorage;
    /** SDK version, reported so the dashboard can show what a visitor is running. */
    sdkVersion: string;
    /** The studio's own release, for the `app_version` breakdown in analytics. */
    appVersion?: string;
}
/**
 * Holds the bearer token and keeps it usable.
 *
 * Two things make this less trivial than it looks in a browser. A tab can stay
 * open for days, long enough for a token to be revoked from the dashboard or
 * rotated by another tab; and several tabs of the same site share one storage,
 * so they race to open sessions. Both come out as a 401 on some later call,
 * which is why the recovery lives here rather than in every caller.
 */
declare class Session {
    private token;
    private externalId;
    private device;
    /** In flight init, shared so concurrent callers do not each open a session. */
    private pending;
    /** The externalId `pending` was started with. */
    private pendingFor;
    private readonly identityListeners;
    private readonly options;
    constructor(options: SessionOptions);
    get deviceId(): string;
    /** As reported to `/auth/init`. Crash reports carry their own copy, frozen at the crash. */
    get deviceInfo(): Readonly<DeviceInfo>;
    get appVersion(): string | undefined;
    /** A token, opening a session if there is none yet. */
    authenticate(): Promise<string>;
    /**
     * Called after the session changed hands (identify with a new user, logout),
     * so modules drop what they hold for the previous one. Internal: the host
     * page already knows, it made the call.
     */
    onIdentityChange(listener: () => void): () => void;
    /**
     * Attaches this browser to a user of the studio's own account.
     *
     * Rotates the session when the identity changes: the token carries the
     * identity server side, so keeping the old one would leave the conversation
     * attributed to whoever was here before. Calling it again with the same id
     * is free, which matters because a host app will call it on every page.
     */
    identify(externalId: string, attributes?: AppwinUserAttributes): Promise<void>;
    /** Writes attributes on the current user, anonymous or identified. */
    updateUser(attributes: AppwinUserAttributes): Promise<void>;
    /**
     * Ends the session and starts over as a new anonymous visitor.
     *
     * The device id is rotated too, not only the token: on a shared machine the
     * next person must not inherit the previous one's thread, and that has to
     * hold even when the revoke never reached the server.
     */
    logout(): Promise<void>;
    /**
     * Runs an authenticated request, re-opening the session once on a 401.
     *
     * The retry is capped at one attempt and only for `unauthorized`: anything
     * else, including the 403 of an undeclared origin, is the studio's to fix and
     * looping on it would just bury the message.
     */
    fetch<T>(req: Omit<HttpRequest, 'token'>): Promise<T>;
    /**
     * Opens a session, collapsing concurrent callers onto one request.
     *
     * Only callers asking for the same identity share it: an `identify` landing
     * while an anonymous init is in flight would otherwise be handed that
     * anonymous token. It waits for the other init instead, then opens its own,
     * so the two land in order and the last identity wins.
     */
    private open;
    private notifyIdentityChange;
    private requestToken;
}

type AnalyticsValue = string | number | boolean;
type AnalyticsProps = Record<string, AnalyticsValue>;
/**
 * What a visitor answered for one purpose. `granted` is the default (opt-out).
 * With `unknown`, events are captured but never uploaded until the answer
 * comes: `granted` sends the backlog, `denied` on every purpose purges it and
 * mutes capture.
 */
type ConsentState = 'granted' | 'unknown' | 'denied';
/** What an event may be used for. `setConsent(state)` without a purpose sets all three. */
type ConsentPurpose = 'analytics' | 'marketing' | 'advertising';
/** @deprecated Use {@link ConsentState}. */
type AnalyticsConsent = ConsentState;
type AnalyticsInitResult = {
    ready: true;
} | {
    ready: false;
    reason: AnalyticsUnavailableReason;
};
/**
 * - `plan` / `disabled`: not in the plan, or switched off on this app in the dashboard.
 * - `origin_not_allowed`: this site's domain is not in the app's web domains (dashboard, SDK tab).
 * - `refused`: the server refused the session for another reason, such as an unknown App ID.
 * - `unreachable`: no answer, captured events wait for the next page load.
 */
type AnalyticsUnavailableReason = 'plan' | 'disabled' | 'origin_not_allowed' | 'refused' | 'unreachable';
interface AnalyticsInitOptions {
    /** Emits a `screen_view` per page, named after its path. Default `true`. */
    pageViews?: boolean;
    /**
     * Reports uncaught errors and unhandled promise rejections, and enables
     * `recordError()`. Default `true`. Turn it off when another tool already
     * reports them and you do not want them twice.
     */
    crashReporting?: boolean;
    /**
     * Session replay, when it is switched on for this app in the dashboard
     * (Analytics, Replays). Default `true`, which starts at `initialize` when
     * the dashboard has it on. `false` never records this site. `'manual'`
     * waits for `startSessionReplay()` and `stopSessionReplay()`, still subject
     * to the dashboard toggle and to consent. Inputs are always masked.
     */
    sessionReplay?: boolean | 'manual';
}

/** Options of `appwin.analytics.recordError()`. */
interface RecordErrorOptions {
    /**
     * Reports the error as a crash instead of a non-fatal error, for an error
     * your own boundary caught but that left the page unusable. Default `false`.
     */
    fatal?: boolean;
}

/**
 * Appwin Analytics: behavioral events for the dashboards, funnels and
 * experiments of the Appwin studio.
 *
 * ```ts
 * await appwin.analytics.initialize()
 * appwin.track('purchase', { plan: 'pro', seats: 3 })
 * ```
 *
 * Events, sessions and consent live on the root of `createAppwin` and work
 * without `initialize()`; this one adds crash reports, page views and replay.
 */
interface AppwinAnalytics {
    /**
     * Starts crash reports, page views and session replay, once the plan and
     * the dashboard toggle allow it. Calling it again returns the first result.
     */
    initialize(options?: AnalyticsInitOptions): Promise<AnalyticsInitResult>;
    /**
     * Queues a custom event. Never throws. `name` must match
     * `^[a-z][a-z0-9_]{0,63}$` and not be a reserved name (`session_start`,
     * `screen_view`...). Props are capped at 20 scalar values, strings at 256
     * characters.
     *
     * @deprecated Use `appwin.track`.
     */
    track(name: string, props?: AnalyticsProps): void;
    /** Records a `screen_view`. Only needed with `pageViews: false`, or for views that are not pages. */
    screen(name: string): void;
    /** Uploads the queue now. Rarely needed: it already flushes on volume, on a timer and when the page is hidden. */
    flush(): Promise<void>;
    /**
     * Answers for the three purposes at once. Can be called before `initialize()`,
     * typically from a consent banner. See {@link AnalyticsConsent}.
     *
     * @deprecated Use `appwin.setConsent`.
     */
    setConsent(consent: AnalyticsConsent): void;
    /**
     * Starts session replay from now, after `initialize({ sessionReplay: 'manual' })`.
     * No-op when replay was passed `false`, when the dashboard has it off, or
     * before `initialize()` has finished. Consent `granted` is still required
     * to record; a call made earlier waits for it.
     */
    startSessionReplay(): void;
    /** Stops the recording started by {@link AppwinAnalytics.startSessionReplay}. A later start begins a new one. */
    stopSessionReplay(): void;
    /**
     * Reports an error your code caught, with its stack and the last screens
     * and events before it. Never throws. Ignored before `initialize()` and with
     * `crashReporting: false`. Uncaught errors and unhandled rejections are
     * reported on their own, without this call.
     *
     * ```ts
     * try {
     *   await checkout()
     * } catch (error) {
     *   appwin.analytics.recordError(error)
     * }
     * ```
     */
    recordError(error: unknown, options?: RecordErrorOptions): void;
}

/**
 * The A/B tests the dashboard runs on this site, read where the site decides what to show (an
 * onboarding, a paywall). Reached as `appwin.experiments`.
 *
 * Values come from the server when `createAppwin` runs and are frozen for the page load: a
 * screen never switches variant under the visitor's eyes, and a change made in the dashboard
 * applies at the next load. The very first visit waits about 1.5 s for the answer, then falls
 * back to your default. Offline, on an error or for an unknown key, every read resolves to
 * `null`: keep your own default (the control) for that case.
 *
 * The first read of a key records an exposure, and every event sent while the visitor is in a
 * test carries `$feature/<key> = <variant>`, so read the variant only where the visitor
 * actually reaches the tested screen.
 *
 * ```ts
 * const variant = await appwin.experiments.variant('paywall_q4')
 * if (variant === 'test') showNewPaywall()
 * else showCurrentPaywall()
 * ```
 */
interface AppwinExperiments {
    /**
     * The variant of `key` for this visitor: the variant key of a multivariate flag, `'true'` for
     * a boolean flag that is on, `null` otherwise (not in the test, unknown key, offline).
     */
    variant(key: string): Promise<string | null>;
    /**
     * The JSON payload of the variant this visitor is in. `null` when the visitor is not in the
     * test or when its variant has no payload. The payload is not validated: pass `parse` to check
     * its shape, and return `null` from it to reject one.
     *
     * ```ts
     * const config = await appwin.experiments.config<PaywallConfig>('paywall_q4')
     * ```
     */
    config<T = unknown>(key: string, parse?: (payload: unknown) => T | null): Promise<T | null>;
}

/**
 * The wire shapes of `/api/sdk/support/v1/**`.
 *
 * Hand-written rather than imported from `@app-win/contracts`, deliberately.
 * That package describes the whole backend, carries Zod at runtime and weighs
 * more than this entire SDK; shipping it to a studio's site to type six
 * endpoints would be absurd. ADR-0036 §5 has these generated from a versioned
 * OpenAPI spec in the end, and this file is what that codegen replaces.
 *
 * Until then the rule is: only what the SDK reads, and nothing renamed. A field
 * that is here must have the same name as on the wire, so the diff against the
 * server contract stays a matter of reading two files side by side.
 */
type ConversationStatus = 'open' | 'resolved' | 'closed';
type MessageAuthorType = 'customer' | 'organization_member' | 'ai_assistant';
/** Cursor page. `nextCursor === null` means there is nothing more to load. */
interface CursorPage<T> {
    data: T[];
    nextCursor: string | null;
    total?: number;
}
interface Attachment {
    id: string;
    messageId: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    /** Signed GET URL, re-signed on every read. Short lived, never persist it. */
    url: string;
    createdAt: string;
}
/** A media already uploaded to storage, handed back when sending a message. */
interface AttachmentInput {
    storageKey: string;
    mimeType: string;
    sizeBytes: number;
    filename: string;
}
interface MessageReaction {
    emoji: string;
    count: number;
    reactedByMe?: boolean;
}
interface Message {
    id: string;
    conversationId: string;
    authorType: MessageAuthorType;
    authorId: string;
    authorNameSnapshot: string | null;
    /** Empty when the message carries only attachments. */
    body: string;
    /** The body in the visitor's language, when the server translated it. */
    translatedBody: string | null;
    sourceLanguage: string | null;
    targetLanguage: string | null;
    attachments: Attachment[];
    reactions: MessageReaction[];
    readAt: string | null;
    createdAt: string;
}
interface Conversation {
    id: string;
    projectId: string;
    customerId: string;
    preview: string | null;
    lastMessageAuthorType: MessageAuthorType | null;
    status: ConversationStatus;
    lastMessageAt: string | null;
    lastReadAt: string | null;
    createdAt: string;
    updatedAt: string;
}
interface Faq {
    id: string;
    categoryId: string;
    question: string;
    answer: string;
    position: number;
    pinned: boolean;
}
interface FaqCategory {
    id: string;
    name: string;
}
interface BrandingColors {
    primary: string;
    primaryForeground: string;
}
/** Feature switches the studio flips from the dashboard. */
interface SdkModules {
    faqEnabled: boolean;
    aiAutoReplyEnabled: boolean;
}
interface MessengerMessaging {
    agentName?: string;
    avatarSource: 'project_logo' | 'custom';
    agentAvatarUrl?: string | null;
    welcomeMessage?: string;
    welcomeMessageEnabled: boolean;
}
type ColorScheme = 'system' | 'light' | 'dark';
type GrayWarmth = 'slate' | 'gray' | 'zinc' | 'neutral' | 'stone';
interface MessengerDesign {
    autoGradient: boolean;
    /** First gradient stop picked by the studio; absent or `null` = derived tint. */
    gradientColor?: string | null;
    colorScheme: ColorScheme;
    grayWarmth: GrayWarmth;
    radius: 'low' | 'medium' | 'high' | 'max';
    bannerSource: 'preset' | 'custom' | 'none';
    presetBannerId: 'emojis' | 'amicale' | 'discret' | 'photo' | 'icon' | 'serious';
    bannerUrl?: string | null;
    bannerFocusY: number;
}
interface MessengerContext {
    projectName: string;
    projectLogoUrl: string | null;
    agentName: string;
    agentAvatarUrl: string | null;
    /** Where the preset banner images are served from. */
    assetsBaseUrl: string;
}
/**
 * Everything the UI needs to render itself, decided server side.
 *
 * `version` doubles as the cache key: the studio changing a colour bumps it,
 * and nothing else has to be invalidated by hand.
 */
interface MessengerConfig {
    colors: BrandingColors;
    modules: SdkModules;
    messaging: MessengerMessaging;
    design: MessengerDesign;
    context: MessengerContext;
    version: number;
    updatedAt: string;
}
/** Pre-signed POST: the browser uploads straight to storage, not through us. */
interface SignedUpload {
    uploadId: string;
    storageKey: string;
    postUrl: string;
    fields: Record<string, string>;
    expiresInSec: number;
}
/** Why Support is on hold: the studio's Grow plan is paused. `title` and `message` are `''` when the server sent none. */
interface SupportPause {
    /** When the pause began, ISO 8601. */
    since: string;
    title: string;
    message: string;
}

interface SendMessageInput {
    body?: string;
    attachments?: AttachmentInput[];
}
/**
 * The headless Support API.
 *
 * This is the whole product without a single pixel: a studio that wants its own
 * interface uses exactly this, and our widget is only its first consumer
 * (ADR-0036 §4). Which is also the rule that keeps the UI honest, since it can
 * reach nothing this class does not expose.
 *
 * Every call goes through `Session.fetch`, so a revoked or rotated token is
 * recovered once and invisibly.
 */
declare class SupportClient {
    private readonly session;
    private readonly storage;
    constructor(session: Session, storage: AppwinStorage);
    /**
     * Whether Support is paused because the studio's Grow plan is. `null` when it
     * is not, or when the server could not be asked. A paused product answers
     * 403 on every other call, so an interface reads this instead.
     */
    pause(): Promise<SupportPause | null>;
    /**
     * Called when the visitor behind this client changes: `identify` with a new
     * user, or `logout`. Everything read before belongs to the previous visitor,
     * so an interface drops it and refetches. Returns the unsubscribe function.
     */
    onVisitorChange(listener: () => void): () => void;
    /** Branding, copy and feature switches, decided by the studio's dashboard. */
    config(signal?: AbortSignal): Promise<MessengerConfig>;
    /** Published FAQ of the project, already translated into the visitor's language. */
    faqs(signal?: AbortSignal): Promise<Faq[]>;
    faqCategories(signal?: AbortSignal): Promise<FaqCategory[]>;
    /** This visitor's threads, most recently active first. */
    conversations(cursor?: string, signal?: AbortSignal): Promise<CursorPage<Conversation>>;
    /**
     * How many threads the studio has replied in since the visitor last looked.
     *
     * Reads the first page only, which is the badge's whole job: past twenty
     * unread threads the number stops meaning anything, and the widget shows
     * `9+` long before that.
     */
    unreadCount(signal?: AbortSignal): Promise<number>;
    conversation(id: string, signal?: AbortSignal): Promise<Conversation>;
    /**
     * Opens a thread. A first message is required, so there is no such thing as
     * an empty conversation sitting in the studio's inbox.
     */
    createConversation(firstMessage: SendMessageInput): Promise<Conversation>;
    /** Newest first, oldest last. Pass `nextCursor` to walk back through history. */
    messages(conversationId: string, cursor?: string, signal?: AbortSignal): Promise<CursorPage<Message>>;
    sendMessage(conversationId: string, input: SendMessageInput): Promise<Message>;
    /** Marks the studio's messages as seen, which is what puts "Read" in the inbox. */
    markRead(conversationId: string): Promise<void>;
    /** Ephemeral, not persisted: the agent sees the visitor typing. */
    setTyping(conversationId: string, isTyping: boolean): Promise<void>;
    toggleReaction(conversationId: string, messageId: string, emoji: string): Promise<Message>;
    updateMessage(conversationId: string, messageId: string, body: string): Promise<Message>;
    deleteMessage(conversationId: string, messageId: string): Promise<void>;
    /**
     * A fresh signed URL for an attachment.
     *
     * The URL handed back with a message expires, so a thread left open in a tab
     * has stale links by the time someone clicks one.
     */
    attachmentUrl(attachmentId: string): Promise<{
        url: string;
    }>;
    /**
     * Uploads a file and returns the reference to attach to a message.
     *
     * Three steps, because the bytes never pass through our API: we sign, the
     * browser POSTs straight to object storage, then we confirm. A studio's
     * visitor sending a 40 MB screen recording therefore costs us no bandwidth.
     */
    upload(file: File, signal?: AbortSignal): Promise<AttachmentInput>;
}

/**
 * Events the messenger reacts to. Anything else on the socket is ignored.
 *
 * `message` carries no conversation id, and that is not an omission: the server
 * sends a minimal payload whose `resourceId` is the MESSAGE id (ADR-0016), so
 * nobody downstream can tell which thread moved without asking. The native SDKs
 * answer it the same way, by refetching the conversation list.
 */
type SupportRealtimeEvent = {
    type: 'message';
} | {
    type: 'conversation';
    conversationId: string;
} | {
    type: 'typing';
    conversationId: string;
    isTyping: boolean;
};
interface RealtimeOptions {
    session: Session;
    /** Gateway origin, e.g. `wss://ws.appwin.io`. */
    gatewayUrl: string;
    onEvent: (event: SupportRealtimeEvent) => void;
    /** Told when the socket comes and goes, so the UI can refetch after a gap. */
    onConnectionChange?: (connected: boolean) => void;
}
/**
 * Live updates for the messenger.
 *
 * The realtime token lasts sixty seconds, far less than a browser tab, so it is
 * minted fresh on every connection attempt rather than held. That also makes
 * reconnection the only recovery path we need: expiry, sleep, network change
 * and a server rolling update all end the same way, in `reconnect`.
 *
 * Events carry no content, only what changed (ADR-0028 §2). The consumer
 * refetches over REST, which keeps one source of truth and means a dropped
 * frame costs a stale view until the next event, never a wrong one.
 */
declare class SupportRealtime {
    private socket;
    private attempts;
    private pingTimer;
    private retryTimer;
    private closed;
    private stopWatchingIdentity;
    /** Bumped by `reopen`, so a token minted for the previous identity is dropped. */
    private generation;
    private readonly options;
    constructor(options: RealtimeOptions);
    connect(): Promise<void>;
    /** Stops for good: no further reconnection, unlike a dropped socket. */
    disconnect(): void;
    private open;
    private reopen;
    private onFrame;
    private startPing;
    private stopPing;
    private clearTimers;
    /**
     * Exponential backoff with jitter. The jitter is the point: a server restart
     * disconnects every visitor of every studio at once, and without it they all
     * come back in the same millisecond.
     */
    private scheduleReconnect;
}

/**
 * Errors the SDK raises.
 *
 * One class with a machine-readable `code`, rather than a class per case: a
 * studio branches on the code, and a hierarchy would only make `instanceof`
 * checks fail across bundlers that duplicate the module.
 */
type AppwinErrorCode = 
/** The declared origins do not include this page (see the dashboard, SDK tab). */
'origin_not_allowed'
/** The organisation's plan does not include the product this call belongs to. */
 | 'plan_upgrade_required'
/** Unknown or disabled App ID. */
 | 'unauthorized'
/** The server refused the payload. */
 | 'bad_request'
/** Asked for something that is not there, or no longer is. */
 | 'not_found'
/** Too many requests from this address. */
 | 'rate_limited'
/** The server failed. */
 | 'server_error'
/** The request never reached the server (offline, DNS, CORS). */
 | 'network'
/** The caller aborted. */
 | 'aborted';
declare class AppwinError extends Error {
    readonly code: AppwinErrorCode;
    /** HTTP status, when the failure came back from the server. */
    readonly status: number | null;
    constructor(code: AppwinErrorCode, message: string, status?: number | null);
    /** True while retrying could plausibly work. */
    get retryable(): boolean;
}

/** Kept in step with the other artefacts by `sdk/scripts/release.mjs`. */
declare const SDK_VERSION = "1.4.0";
interface AppwinOptions {
    /** The App ID of the project, from the dashboard's SDK tab. */
    appId: string;
    /**
     * Your own user's id, when they are signed in. Optional: an anonymous
     * visitor is a perfectly good customer, they just come back as a lead.
     * Same as calling `identify(externalId)` right after creation.
     */
    externalId?: string;
    /** Your site's release (version, build hash...), for the `app_version` breakdown in analytics. */
    appVersion?: string;
    /** Override for self-hosted or staging setups. */
    apiUrl?: string;
    /** Override of the live socket's URL (`connect`), for self-hosted or staging setups. */
    gatewayUrl?: string;
    /**
     * The parent domain of several sites running this app (`'.example.com'`): the device, the
     * current session, its replay and the consent answers are also kept in first-party cookies
     * there, so a visit that goes from `www.` to `app.` stays one session and one replay. Unset,
     * each site keeps its own (`localStorage` is per origin).
     */
    cookieDomain?: string;
}
/**
 * Appwin on the web, headless: Support, Analytics and the user's identity.
 *
 * This is the whole product without any interface, which is the layer the
 * widget is built on and the layer a studio uses when it wants its own
 * (ADR-0036 §4). Nothing here touches the DOM, so it runs in a worker, in a
 * test, or server side just as well as in a page.
 *
 * ```ts
 * const appwin = createAppwin({ appId: 'aaaa-...' })
 * const config = await appwin.support.config()
 * const { data } = await appwin.support.conversations()
 * ```
 */
interface Appwin {
    support: SupportClient;
    analytics: AppwinAnalytics;
    /** The A/B tests the dashboard runs on this site. See `AppwinExperiments`. */
    experiments: AppwinExperiments;
    /**
     * Records an event, from the moment `createAppwin` returns: no
     * `analytics.initialize()` needed. Never throws. `name` must match
     * `^[a-z][a-z0-9_]{0,63}$` and not be a reserved name (`session_start`,
     * `app_open`, `screen_view`...). Props are capped at 20 scalar values,
     * strings at 256 characters. Each event leaves with the purposes granted at
     * the time it is sent.
     */
    track(name: string, props?: AnalyticsProps): void;
    /**
     * Records what the visitor answered, typically from a consent banner.
     * Without `purpose`, the answer holds for `analytics`, `marketing` and
     * `advertising`. Everything is granted until the visitor says otherwise;
     * `unknown` keeps events on the device until the answer comes, and refusing
     * the three purges them.
     */
    setConsent(state: ConsentState, purpose?: ConsentPurpose): void;
    /**
     * Opens the live connection. Optional: every read works over REST without
     * it, and it is what a page that only shows an unread badge can skip.
     */
    connect(onEvent: (event: SupportRealtimeEvent) => void, onConnectionChange?: (connected: boolean) => void): SupportRealtime;
    /**
     * Attaches this browser to one of your users, merging the anonymous visitor
     * they were into it. Safe to call on every page: repeating the same id opens
     * no new session. `attributes`, when given, are written as by `updateUser`.
     *
     * @throws {AppwinError} `bad_request` when `externalId` is empty.
     */
    identify(externalId: string, attributes?: AppwinUserAttributes): Promise<void>;
    /**
     * Writes what you know about the current user (email, name, plan...). An
     * omitted field is left untouched. Works on an anonymous visitor too.
     */
    updateUser(attributes: AppwinUserAttributes): Promise<void>;
    /**
     * Call it when your own user signs out: ends the session and continues as a
     * new anonymous visitor, so the next person on a shared machine does not
     * read the previous one's support. Never rejects on a network failure.
     */
    logout(): Promise<void>;
}
declare function createAppwin(options: AppwinOptions): Appwin;

export { type AnalyticsConsent, type AnalyticsInitOptions, type AnalyticsInitResult, type AnalyticsProps, type AnalyticsUnavailableReason, type AnalyticsValue, type Appwin, type AppwinAnalytics, AppwinError, type AppwinErrorCode, type AppwinExperiments, type AppwinOptions, type AppwinUserAttributes, type Attachment, type AttachmentInput, type BrandingColors, type ColorScheme, type ConsentPurpose, type ConsentState, type Conversation, type ConversationStatus, type CursorPage, type Faq, type FaqCategory, type GrayWarmth, type Message, type MessageAuthorType, type MessageReaction, type MessengerConfig, type MessengerContext, type MessengerDesign, type MessengerMessaging, type RecordErrorOptions, SDK_VERSION, type SdkModules, type SendMessageInput, type SignedUpload, SupportClient, type SupportPause, SupportRealtime, type SupportRealtimeEvent, createAppwin };
