/*
 * The streaming calendar (stats handoff §7): a GitHub-style year grid with
 * per-day stream hours, the pink intensity scale and the weekly goal
 * circles. Data comes from GET /api/statistics/calendar for the active
 * project's channel definitions; refetched when the channel set or the year
 * changes. Plain CSS grid — no chart library.
 */

/** @jsx m */
import { apiJson } from "@ui/api_client";
import { Card } from "@ui/components/";
import { inputValue } from "@ui/dom";
import { t } from "@ui/i18n";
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

/** Short month labels; English standalones, matching the rest of the UI. */
const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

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

/** Monday (epoch ms) of the week containing this local date. */
function mondayOf(year: number, month: number, day: number): number {
	const d = new Date(year, month, day);
	d.setHours(0, 0, 0, 0);
	d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
	return d.getTime();
}

/** One day cell; the day's hours replace the dot when something streamed. */
function dayCell(
	day: CalendarDay | undefined,
	tooltip: string,
	future: boolean,
	isToday: boolean,
): m.Children {
	if (future)
		return (
			<span class="stat-cal-cell stat-cal-future" title={tooltip}>
				·
			</span>
		);
	if (!day)
		return (
			<span
				class={`stat-cal-cell stat-cal-level-0${isToday ? " stat-cal-today" : ""}`}
				title={tooltip}
			>
				·
			</span>
		);
	return (
		<span
			class={`stat-cal-cell stat-cal-level-${intensity(day.hours)}${isToday ? " stat-cal-today" : ""}`}
			title={tooltip}
		>
			{day.hours}
		</span>
	);
}

/** One month: header, leading pads, day cells and a week circle drawn
 * above the first day of each week the month touches. */
function monthGrid(
	year: number,
	month: number,
	byDate: Map<string, CalendarDay>,
	doneWeeks: Set<number>,
	today: Date,
): m.Children {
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
	const seenWeeks = new Set<number>();
	for (let day = 1; day <= daysInMonth; day++) {
		const date = new Date(year, month, day);
		const key = dateKey(year, month, day);
		const tooltip = `${day}. ${MONTHS[month]} ${year}`;
		const monday = mondayOf(year, month, day);
		if (!seenWeeks.has(monday)) {
			seenWeeks.add(monday);
			const done = doneWeeks.has(monday);
			cells.push(
				<span
					class="stat-cal-weekpad"
					key={`week-${monday}`}
					title={
						done
							? t("statistics.calendar_week_done")
							: monday === todayMs
								? t("statistics.calendar_week_open")
								: ""
					}
				>
					<span
						class={
							done
								? "stat-cal-week stat-cal-week-done"
								: monday === todayMs
									? "stat-cal-week stat-cal-week-current"
									: "stat-cal-week"
						}
					/>
				</span>,
			);
		}
		cells.push(
			<span key={key}>
				{dayCell(
					byDate.get(key),
					tooltip,
					date.getTime() > todayMs,
					date.getTime() === todayMs,
				)}
			</span>,
		);
	}
	return (
		<div class="stat-cal-month" key={month}>
			<span class="stat-cal-month-head">{MONTHS[month]}</span>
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
					<span class="stat-cal-legend-week">
						<span class="stat-cal-week stat-cal-week-done" />
						{t("statistics.calendar_week_done")}
					</span>
				</div>
				{specs.length === 0 ? (
					<p class="muted">
						No channels defined for this project — add them on the Projects page
						to see the calendar.
					</p>
				) : (
					<div class="stat-cal-months">
						{(() => {
							const byDate = new Map(
								(payload?.days ?? []).map((day) => [day.date, day]),
							);
							const doneWeeks = new Set(
								(payload?.weeks ?? []).map((week) => week.weekIndex),
							);
							return MONTHS.map((_, month) =>
								monthGrid(state.year, month, byDate, doneWeeks, today),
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
