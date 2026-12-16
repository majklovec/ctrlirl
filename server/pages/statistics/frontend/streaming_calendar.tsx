/*
 * The streaming calendar (stats handoff §7): a GitHub-style year grid with
 * per-day stream hours and the pink intensity scale; weekend columns carry a
 * hatch over that same colour, and the hours only show on hover. Data comes
 * from
 * GET /api/statistics/calendar for the active project's channel definitions;
 * refetched when the channel set or the year changes. Plain CSS grid — no
 * chart library.
 */

/** @jsx m */
import { apiJson } from "@ui/api_client";
import { Card } from "@ui/components/";
import { inputValue } from "@ui/dom";
import { currentLanguage, t } from "@ui/i18n";
import type { MithrilJSXComponent } from "@ui/jsx";
// biome-ignore lint/style/useImportType: used in JSX
import m from "mithril";
import { getActiveProjectId } from "../../../shell/project_select";
import "./statistics.css";

export interface CalendarDay {
	/** `YYYY-MM-DD` (server local time). */
	date: string;
	hours: number;
	streams: number;
}
export interface CalendarWeek {
	/** Monday of the week, epoch ms (the completed-week marker). */
	weekIndex: number;
	daysStreamed: number;
}
export interface CalendarPayload {
	year: number;
	days: CalendarDay[];
	weeks: CalendarWeek[];
}

/** Pink intensity steps by daily hours (the handoff's scale): 0 → empty,
 * then progressively brighter pink up to > 18 h. */
function intensity(hours: number): number {
	if (hours <= 0) return 0;
	if (hours <= 2) return 1;
	if (hours <= 6) return 2;
	if (hours <= 12) return 3;
	if (hours <= 18) return 4;
	return 5;
}

/** Locale-aware short month names for the tooltips — the UI language picks
 * the Intl locale, so each one gets its own abbreviations. */
const MONTH_CACHE = new Map<string, string[]>();
function shortMonths(): string[] {
	const lang = currentLanguage();
	const cached = MONTH_CACHE.get(lang);
	if (cached) return cached;
	const names: string[] = [];
	for (let month = 0; month < 12; month++) {
		const label = new Date(2020, month, 1).toLocaleString(lang, {
			month: "short",
		});
		names.push(label.replace(/\.$/, ""));
	}
	MONTH_CACHE.set(lang, names);
	return names;
}

const state = {
	year: new Date().getFullYear(),
	payload: null as CalendarPayload | null,
};

/** Minimum streamed days a week needs for the fulfilment marker. */
const WEEK_FULFIL_DAYS = 4;

/** Fetch the calendar for the active project (whose channel definitions the
 * API reads) for the selected year. `hasChannels` gates the fetch on the
 * page's known channel set — the API always uses the project's own list. */
async function refresh(hasChannels: boolean): Promise<void> {
	if (!hasChannels) {
		state.payload = null;
		return;
	}
	try {
		const query = new URLSearchParams({ year: String(state.year) });
		const project = getActiveProjectId();
		if (project) query.set("project", project);
		state.payload = await apiJson<CalendarPayload>(
			`/api/statistics/calendar?${query}`,
		);
	} catch {
		state.payload = null;
	} finally {
		void m.redraw();
	}
}

/** `YYYY-MM-DD` of a local date (the API's key format). */
function dateKey(year: number, month: number, day: number): string {
	return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** One day cell; the day's hours only show in the cell's hover tooltip. */
function dayCell(
	day: CalendarDay | undefined,
	tooltip: string,
	future: boolean,
	isToday: boolean,
	weekend: boolean,
): m.Children {
	const weekendClass = weekend ? " stat-cal-weekend" : "";
	if (future)
		return (
			<span
				class={`stat-cal-cell stat-cal-future${weekendClass}`}
				title={tooltip}
			/>
		);
	if (!day)
		return (
			<span
				class={`stat-cal-cell stat-cal-level-0${weekendClass}${isToday ? " stat-cal-today" : ""}`}
				title={tooltip}
			/>
		);
	return (
		<span
			class={`stat-cal-cell stat-cal-level-${intensity(day.hours)}${weekendClass}${isToday ? " stat-cal-today" : ""}`}
			title={tooltip}
		/>
	);
}

/** One month: header and one row per week (Monday is the first column).
 * Each row carries a fulfilment marker next to it — a week counts when the
 * user streamed at least `WEEK_FULFIL_DAYS` of its days. */
function monthGrid(
	year: number,
	month: number,
	byDate: Map<string, CalendarDay>,
	fulfilled: Map<number, number>,
	today: Date,
): m.Children {
	const months = shortMonths();
	const daysInMonth = new Date(year, month + 1, 0).getDate();
	const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7; // Monday = 0
	const todayMs = new Date(
		today.getFullYear(),
		today.getMonth(),
		today.getDate(),
	).getTime();
	/** `YYYY-MM-DD` → local midnight epoch ms (the API's week-key unit). */
	const localMs = (key: string): number => {
		const [y, mth, d] = key.split("-").map(Number);
		return new Date(y ?? 1970, (mth ?? 1) - 1, d ?? 1).getTime();
	};
	const rows: m.Children[] = [];
	let cells: m.Children[] = [];
	let rowIdx = 0;
	let weekHasDay = false;
	let weekStreamDays = 0;
	/** The row's week: Monday midnight and its end (next-Monday midnight,
	 * local) in epoch ms — derived from the row's FIRST day, because a row
	 * split at a month edge does not start on Monday itself. */
	let weekMondayMs = 0;
	let weekEndMs = 0;
	const closeRow = () => {
		if (weekHasDay) {
			// Pad a short trailing week so the fulfilment marker always
			// lands in the same aligned column on the right, even when the
			// row holds fewer than 7 days (month end).
			for (let fill = cells.length; fill < 7; fill++)
				cells.push(<span class="stat-cal-pad" key={`pad-end-${fill}`} />);
			// A week can only be judged once it has ended.
			const ended = weekEndMs <= todayMs;
			const monday = weekMondayMs;
			const known = fulfilled.get(monday);
			const done = known !== undefined && known >= WEEK_FULFIL_DAYS;
			const streamed = known ?? weekStreamDays; // payload truth when present
			// `count` drives both i18next plural forms (_one/_few/_many/…)
			// and the {{count}} interpolation in the week tooltips.
			const tip = done
				? t("statistics.calendar_week_done_tip", { count: streamed })
				: t("statistics.calendar_week_todo_tip", {
						count: WEEK_FULFIL_DAYS,
					});
			cells.push(
				<span
					key="week-mark"
					class={`stat-cal-week-mark${done ? " stat-cal-week-done" : ""}`}
					title={ended ? tip : undefined}
				/>,
			);
		}
		rows.push(
			<span class="stat-cal-week" key={`w-${year}-${month}-${rowIdx}`}>
				{cells}
			</span>,
		);
		rowIdx++;
	};
	for (let i = 0; i < firstWeekday; i++)
		cells.push(<span class="stat-cal-pad" key={`pad-${i}`} />);
	for (let day = 1; day <= daysInMonth; day++) {
		const date = new Date(year, month, day);
		if (day > 1 && date.getDay() === 1) {
			closeRow();
			cells = [];
			weekHasDay = false;
			weekStreamDays = 0;
		}
		const key = dateKey(year, month, day);
		if (!weekHasDay) {
			const monday = new Date(year, month, day);
			monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
			weekMondayMs = monday.getTime();
			monday.setDate(monday.getDate() + 7);
			weekEndMs = monday.getTime();
		}
		const weekday = date.getDay();
		const entry = byDate.get(key);
		const tooltip =
			entry && entry.hours > 0
				? `${day}. ${months[month]} ${year} — ${entry.hours} h`
				: `${day}. ${months[month]} ${year}`;
		cells.push(
			<span class="stat-cal-daycell" key={key}>
				{dayCell(
					entry,
					tooltip,
					date.getTime() > todayMs,
					date.getTime() === todayMs,
					weekday === 0 || weekday === 6,
				)}
			</span>,
		);
		weekHasDay = true;
		if (entry && entry.streams > 0) weekStreamDays++;
	}
	if (cells.length) closeRow();
	return (
		<div class="stat-cal-month" key={month}>
			<span class="stat-cal-month-head">{months[month]}</span>
			{rows}
		</div>
	);
}

interface CalendarVnode {
	attrs: { specs: readonly string[] };
}

/** The specs the calendar last rendered with (onupdate's comparator). */
let lastSeenSpecs: readonly string[] = [];

export const StreamingCalendar = {
	view: (vnode) => {
		const specs = vnode.attrs.specs as readonly string[];
		const payload = state.payload;
		const thisYear = new Date().getFullYear();
		const today = new Date();
		const years = Array.from({ length: 5 }, (_, i) => thisYear - i);
		return (
			<Card
				title={t("statistics.calendar_title")}
				class="stat-calendar-card"
				headActions={
					<select
						aria-label={t("statistics.calendar_title")}
						value={state.year}
						onchange={(e: Event) => {
							state.year = Number(inputValue(e));
							void refresh(specs.length > 0);
						}}
					>
						{years.map((year) => (
							<option key={year} value={year}>
								{year}
							</option>
						))}
					</select>
				}
			>
				<div class="stat-cal-legend">
					<span class="muted">{t("statistics.calendar_less_tip")}</span>
					{[0, 1, 2, 3, 4, 5].map((level) => (
						<span
							key={level}
							class={`stat-cal-swatch stat-cal-level-${level}`}
						/>
					))}
					<span class="muted">{t("statistics.calendar_more_tip")}</span>
					<span class="stat-cal-legend-extra">
						<span class="stat-cal-swatch stat-cal-weekend" />
						{t("statistics.calendar_weekend_tip")}
					</span>
					<span class="stat-cal-legend-extra">
						<span class="stat-cal-week-mark stat-cal-week-done" />
						{t("statistics.calendar_week_tip", { count: WEEK_FULFIL_DAYS })}
					</span>
					<span class="stat-cal-legend-extra">
						<span class="stat-cal-week-mark" />
						{t("statistics.calendar_week_todo_legend")}
					</span>
				</div>
				{specs.length === 0 ? (
					<p class="muted">{t("statistics.no_channels_calendar")}</p>
				) : (
					<div class="stat-cal-months">
						{(() => {
							const byDate = new Map(
								(payload?.days ?? []).map((day) => [day.date, day]),
							);
							// weekIndex (Monday, epoch ms) → streamed days; only weeks
							// that reached the fulfilment threshold are in the payload,
							// so a missing week reads as "not fulfilled" in the UI.
							const fulfilled = new Map(
								(payload?.weeks ?? []).map((week) => [
									week.weekIndex,
									week.daysStreamed,
								]),
							);
							return Array.from({ length: 12 }, (_, month) =>
								monthGrid(state.year, month, byDate, fulfilled, today),
							);
						})()}
					</div>
				)}
			</Card>
		);
	},
	oncreate(vnode: CalendarVnode) {
		lastSeenSpecs = vnode.attrs.specs;
		void refresh(vnode.attrs.specs.length > 0);
	},
	onupdate(vnode: CalendarVnode) {
		// Mithril calls onupdate with the single current vnode, so the last
		// seen specs live in module state; refetch when they change.
		const prev = lastSeenSpecs;
		const next = vnode.attrs.specs;
		if (prev.length !== next.length || prev.some((spec, i) => spec !== next[i]))
			void refresh(next.length > 0);
		lastSeenSpecs = next;
	},
} as MithrilJSXComponent<{ specs: readonly string[] }>;
