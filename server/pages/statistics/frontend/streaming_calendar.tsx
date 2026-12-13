/*
 * The streaming calendar (stats handoff §7): a GitHub-style year grid with
 * per-day stream hours and the pink intensity scale; weekend columns get a
 * distinct background and the hours only show on hover. Data comes from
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

/** One month: header, leading pads and the day cells (Monday is the first
 * column). */
function monthGrid(
	year: number,
	month: number,
	byDate: Map<string, CalendarDay>,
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
	const cells: m.Children[] = [];
	for (let i = 0; i < firstWeekday; i++)
		cells.push(<span class="stat-cal-pad" key={`pad-${i}`} />);
	for (let day = 1; day <= daysInMonth; day++) {
		const date = new Date(year, month, day);
		const key = dateKey(year, month, day);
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
	}
	return (
		<div class="stat-cal-month" key={month}>
			<span class="stat-cal-month-head">{months[month]}</span>
			<span class="stat-cal-grid">{cells}</span>
		</div>
	);
}

interface CalendarVnode {
	attrs: { specs: readonly string[] };
}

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
				</div>
				{specs.length === 0 ? (
					<p class="muted">{t("statistics.no_channels_calendar")}</p>
				) : (
					<div class="stat-cal-months">
						{(() => {
							const byDate = new Map(
								(payload?.days ?? []).map((day) => [day.date, day]),
							);
							return Array.from({ length: 12 }, (_, month) =>
								monthGrid(state.year, month, byDate, today),
							);
						})()}
					</div>
				)}
			</Card>
		);
	},
	oncreate(vnode: CalendarVnode) {
		void refresh(vnode.attrs.specs.length > 0);
	},
	onupdate(vnode: CalendarVnode, prevVnode: CalendarVnode) {
		const prev = prevVnode.attrs.specs;
		const next = vnode.attrs.specs;
		if (prev.length !== next.length || prev.some((spec, i) => spec !== next[i]))
			void refresh(next.length > 0);
	},
} as MithrilJSXComponent<{ specs: readonly string[] }>;
