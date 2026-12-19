export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  DEV_ADMIN_BYPASS?: string;
  /** Secret: Passwort fürs Backend (wrangler secret put ADMIN_PASSWORD) */
  ADMIN_PASSWORD?: string;
}

export type PuzzleType = "wordle";
export type PaywallMode = "off" | "shadow" | "on";
export type PaywallStyle = "soft" | "hard";
export type Segment = "all" | "member" | "nonmember" | "former";
export type Slot = "win_title" | "win" | "lose" | "trial_hint" | "paywall";

export interface PuzzleRow {
  id: string;
  slug: string;
  name: string;
  type: PuzzleType;
  active: number;
  settings: string;
  logo_key: string | null;
  accent_color: string | null;
  weekdays: string;
  paywall_mode: PaywallMode;
  paywall_style: PaywallStyle;
  trial_limit: number;
  weekly_free: number;
  membership_url: string | null;
  winback_url: string | null;
  share_text: string | null;
  header_html: string | null;
  impressum_url: string | null;
  newsletter_platform: "mailchimp" | "beehiiv";
  word_list_id: string | null;
  nickname_list_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PauseRow {
  id: string;
  puzzle_id: string;
  start_date: string;
  end_date: string;
  label: string | null;
}

export interface MessageRow {
  id: string;
  puzzle_id: string;
  segment: Segment;
  slot: Slot;
  title: string | null;
  text: string;
  button_text: string | null;
  button_url: string | null;
  active: number;
  sort_order: number;
  show_on: string | null;
  action_id: string | null;
}

export type ActionAudience = "all" | "member" | "nonmember";
export const ACTION_AUDIENCES: Record<ActionAudience, string> = {
  all: "Alle",
  member: "Nur Member",
  nonmember: "Nur Nicht-Member (inkl. Ehemalige)",
};

export interface ActionRow {
  id: string;
  puzzle_id: string;
  name: string;
  emoji: string | null;
  weekdays: string;
  start_date: string;
  end_date: string | null;
  skip_dates: string;
  audience: ActionAudience;
  partner_label: string | null;
  partner_name: string | null;
  partner_url: string | null;
  partner_logo_key: string | null;
  accent_color: string | null;
  active: number;
  created_at: string;
  updated_at: string;
  prize_enabled: number;
  prize_label: string | null;
  prize_where: string | null;
}

export interface VoucherRow {
  id: string;
  action_id: string;
  puzzle_id: string;
  uid: string;
  day: string;
  code: string;
  created_at: string;
  redeemed_at: string | null;
}

export type ListLanguage = "de" | "en" | "other";
export const LIST_LANGUAGES: Record<ListLanguage, string> = { de: "Deutsch", en: "Englisch", other: "Andere" };

export interface WordListRow {
  id: string;
  name: string;
  language: ListLanguage;
  word_length: number;
  created_at: string;
  updated_at: string;
}

export interface NicknameListRow {
  id: string;
  name: string;
  prefixes: string;
  animals: string;
  created_at: string;
  updated_at: string;
}

export interface WordListItemRow {
  id: string;
  list_id: string;
  word: string;
  position: number;
}

export interface EntryRow {
  id: string;
  puzzle_id: string;
  solution: string;
  data: string | null;
  position: number;
  played_on: string | null;
}

export const PUZZLE_TYPES: Record<PuzzleType, { label: string; defaultSettings: Record<string, unknown> }> = {
  wordle: { label: "Wordle (Wort erraten)", defaultSettings: { wordLength: 5, maxAttempts: 6 } },
};

export const SEGMENTS: { id: Segment; label: string; hint: string }[] = [
  { id: "all", label: "Für alle", hint: "Wird allen Gruppen gezeigt, zusätzlich zu den gruppenspezifischen Texten." },
  { id: "member", label: "Member", hint: "Keine Paywall und kein Trial-Hinweis." },
  { id: "nonmember", label: "Nicht-Member", hint: "Trial, danach Paywall mit Wochenrätsel." },
  { id: "former", label: "Ehemalige", hint: "Gleiche Regeln wie Nicht-Member, eigene Rückhol-Texte. Wo hier für einen Platz nichts steht, sehen Ehemalige die Nicht-Member-Texte." },
];

export const SLOTS: { id: Slot; label: string; hint: string; button: boolean; title: boolean; memberOnlyHidden?: boolean }[] = [
  { id: "win_title", label: "Titel bei Sieg", hint: "Zufällig gewählte Überschrift im Sieg-Dialog, z.B. «Chapeau!». Mit Datum: fixe Überschrift an diesem Tag.", button: false, title: false },
  { id: "win", label: "Sprüche bei Sieg", hint: "Pro Sieg wird einer zufällig gezogen. Hat ein Text ein Datum, kommt an diesem Tag nur er. Optional mit Button.", button: true, title: false },
  { id: "lose", label: "Sprüche bei Niederlage", hint: "Pro Niederlage wird einer zufällig gezogen. Hat ein Text ein Datum, kommt an diesem Tag nur er. Optional mit Button.", button: true, title: false },
  { id: "trial_hint", label: "Trial-Hinweis", hint: "Erscheint, wenn noch 5 oder weniger Gratis-Rätsel übrig sind. Platzhalter: {rest} = Gratis-Rätsel nach dem heutigen", button: true, title: false, memberOnlyHidden: true },
  { id: "paywall", label: "Paywall / Member-Teaser", hint: "Weiche Paywall: Kasten unter den gesperrten Extras im Ergebnis (Platzhalter {archiv} = Anzahl Archiv-Rätsel). Harte Paywall: Sperre nach Ablauf des Trials (Platzhalter {naechstesGratis} = z.B. «Montag, 19. Oktober»).", button: true, title: true, memberOnlyHidden: true },
];
