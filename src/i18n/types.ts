import type { PartId, RetiredTileId } from '../../worker/src/tiles';
import type { AuxiliaryTileId, DisplayTileId, SummaryState } from '../lib/statusTiles';

export const LOCALES = ['ja', 'en', 'sv'] as const;
export type Lang = (typeof LOCALES)[number];

/** Bot-tan's utility-AI states, as emitted by the biorhythm server. */
export const STATUSES = ['Sleep', 'WakeUp', 'Study', 'FreeTime', 'Relax'] as const;
export type Status = (typeof STATUSES)[number];

/** Colours a history bar can take. */
export const BAR_LEVELS = ['ok', 'stale', 'down', 'none', 'unreachable'] as const;
export type BarLevelId = (typeof BAR_LEVELS)[number];

/** What a status-page incident can be about: a tile, or the recorder failing to reach /health. */
export type IncidentKindId = 'down' | 'stale' | 'unreachable';

export const HEALTH_STATES = ['ok', 'stale', 'down', 'unknown', 'unconfigured'] as const;
export type HealthStateId = (typeof HEALTH_STATES)[number];

/**
 * Interaction types the timeline marks. Kept in step with TIMELINE_EVENT_TYPES
 * in the biorhythm server's publicApi.ts.
 */
export const TIMELINE_EVENTS = [
  'fortune',
  'cheer',
  'analysis',
  'dj',
  'anniversary',
  'answer',
  'recap',
] as const;

export interface ProfileRow {
  label: string;
  value: string;
}

export interface CharacterCopy {
  /** Heading emoji, e.g. 🦋 */
  emoji: string;
  name: string;
  /** One-line epithet shown under the name. */
  tagline: string;
  profileHeading: string;
  profile: ProfileRow[];
  personalityHeading: string;
  /** Rendered as separate paragraphs. */
  personality: string[];
  imageAlt: string;
}

export type LinkId =
  | 'nagi'
  | 'bluesky'
  | 'fediverse'
  | 'room'
  | 'labeler'
  | 'discord'
  | 'diary'
  | 'youtube'
  | 'patreon'
  | 'fanbox'
  | 'github';

export interface LinkCopy {
  /** Selects the artwork in Links.astro; not shown to the reader. */
  id: LinkId;
  /** Fallback mark for links with no artwork. */
  emoji: string;
  title: string;
  description: string;
  href: string;
}

export interface Dictionary {
  meta: {
    title: string;
    description: string;
    ogAlt: string;
  };

  nav: {
    about: string;
    dashboard: string;
    friends: string;
    links: string;
    /**
     * The memory graph at /memory. The page itself is English-only, but the
     * link to it is ordinary navigation and reads in the visitor's language.
     */
    memory: string;
    /** The status page (/status/). */
    status: string;
    /** Label of the *other* language, used on the toggle button. */
    switchTo: string;
    skipToContent: string;
  };

  hero: {
    /** Rendered as separate lines inside a blockquote. */
    catch: string[];
    subtitle: string;
    scrollHint: string;
    imageAlt: string;
    cta: string;
  };

  about: {
    heading: string;
    lead: string;
    character: CharacterCopy;
    /** Extra "did you know" notes rendered as taped-on sticky notes. */
    notes: { emoji: string; text: string }[];
    snsHeading: string;
  };

  dashboard: {
    heading: string;
    statsHeading: string;
    lead: string;
    liveLabel: string;
    jstLabel: string;
    connection: {
      connecting: string;
      open: string;
      closed: string;
      error: string;
    };
    mood: {
      heading: string;
      nextLabel: string;
      statusLabels: Record<Status, string>;
      statusHeading: string;
    };
    energy: {
      label: string;
      /** Screen-reader description of the meter, e.g. "Energy: 62%". */
      aria: string;
    };
    /**
     * The live tiles moved to the status page. The home page keeps a link to it
     * with a one-line live summary in place of the old strip.
     */
    health: {
      heading: string;
      linkLabel: string;
      linkLead: string;
      summary: Record<SummaryState, string>;
    };
    timeline: {
      heading: string;
      /** Legend/axis furniture. */
      energyLabel: string;
      nowLabel: string;
      empty: string;
      error: string;
      previousDay: string;
      nextDay: string;
      today: string;
      /** Accessible name for the segment buttons: "{time}, {status}". */
      segmentAria: string;
      tableLabel: string;
      tableHeaders: { time: string; status: string; mood: string; energy: string };
      eventLabels: Record<string, string>;
    };
    common: {
      aiRequests: string;
      localAiRequests: string;
      aiErrorRate: string;
      rateLimitHour: string;
      rateLimitDay: string;
      rateUsage: string;
    };
    bsky: {
      heading: string;
      currentFollowers: string;
      likes: string;
      affirmations: string;
      affirmedUsers: string;
      fortune: string;
      cheer: string;
      analysis: string;
      dj: string;
      anniversary: string;
      answer: string;
    };
    nagi: {
      heading: string;
      totalUsers: string;
      totalReactions: string;
      totalPosts: string;
    };
    fedi: {
      heading: string;
      currentFollowers: string;
      reactions: string;
      affirmations: string;
      affirmedUsers: string;
      fortune: string;
      analysis: string;
    };
    /** Previous calendar day's increase, shown under a current total. */
    previousDayIncrease: string;
    charts: {
      followerHistory: string;
      followerHistoryX: string;
      followerHistoryY: string;
      nagiUserHistory: string;
      nagiUserHistoryY: string;
      fediFollowerHistory: string;
      nagiActivityHistory: string;
      nagiActivityReactions: string;
      nagiActivityPosts: string;
      langBreakdown: string;
      langCount: string;
      /** Bucket label for the long tail of minor languages. */
      langOther: string;
      dailyInterval: string;
      hourlyInterval: string;
      currentBreakdown: string;
      pointDetail: string;
      empty: string;
    };
    topPost: {
      heading: string;
      commentLabel: string;
      empty: string;
      error: string;
      networkLabels: { bsky: string; nagi: string };
    };
    learnedThings: {
      heading: string;
      empty: string;
      /** Link to the complete, English-only memory space at /memory. */
      viewMemory: string;
      /** Accessible label for a tag link. Supports the {label} placeholder. */
      searchLabel: string;
    };
    /** Shown when the WebSocket never connects. */
    offline: string;
  };

  /** The status page: live state, 90-day history, and recent incidents. */
  status: {
    metaTitle: string;
    metaDescription: string;
    navTop: string;
    heading: string;
    lead: string;
    /** Banner across the top. `unknown` is shown until the first reading lands. */
    banner: Record<SummaryState, string>;
    /** Supports {time}. */
    lastUpdated: string;
    legend: Record<BarLevelId, string>;
    tiles: Record<DisplayTileId, { name: string; role: string }>;
    /**
     * Recorded like a tile, shown inside another tile's details. `name` is also
     * the subject of its incidents; `note` says what it helps with and that it
     * does not count towards the tile it sits in.
     */
    auxiliaryTiles: Record<AuxiliaryTileId, { name: string; note: string }>;
    parts: Record<PartId, string>;
    /** Current state of a tile or probe. */
    states: Record<HealthStateId, string>;
    /** Supports {days}. */
    pastDays: string;
    today: string;
    last24h: string;
    now: string;
    details: string;
    /** Accessible name of the percentage. Supports {days} and {percent}. */
    uptimeAria: string;
    /** How each tile's percentage is counted, shown inside its details. */
    uptimeRules: {
      standard: string;
      colocated: string;
      staleIsUp: string;
      /** Tiles the recorder checks from outside itself (Nagi Frontend). */
      probe: string;
    };
    /** Shown on a tile with no live part in /health yet. */
    unmonitored: string;
    /** Supports {percent}. */
    diskUsage: string;
    /** Bar breakdown. Minute lines support {minutes}. */
    tip: {
      hourRange: string;
      ok: string;
      stale: string;
      down: string;
      unreachable: string;
      unknown: string;
      none: string;
    };
    incidents: {
      heading: string;
      empty: string;
      /** "{subject} {kind}": the verb phrase for each kind. */
      kinds: Record<IncidentKindId, string>;
      /** Subject used for recorder outages. */
      fetchSubject: string;
      /** Tiles no longer recorded on their own; old incidents still carry these subjects. */
      retiredSubjects: Record<RetiredTileId, string>;
      /** Supports {subject}, {kind}, {range}, {duration}, {status}. */
      line: string;
      ongoing: string;
      resolved: string;
      /** Supports {minutes}. */
      minutes: string;
      /** Supports {hours} and {minutes}. */
      hours: string;
    };
    loading: string;
    loadError: string;
    backToTop: string;
  };

  friends: {
    heading: string;
    lead: string;
    characters: CharacterCopy[];
    morpho: {
      emoji: string;
      name: string;
      text: string;
    };
  };

  links: {
    heading: string;
    lead: string;
    primary: LinkCopy[];
    secondaryHeading: string;
    secondary: LinkCopy[];
  };

  footer: {
    madeBy: string;
    authorName: string;
    authorHref: string;
    specialThanksTitle: string;
    translationProofreading: string;
    supporters: string;
    backToTop: string;
  };
}
