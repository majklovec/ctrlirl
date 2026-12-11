Here is the comprehensive, full-detail handoff document for the implementing AI agent.

---

# HANDOFF: Statistics Page, Shared Stats Core & Streaming Calendar

**Target Repo:** `github.com/majklovec/ctrlirl`  
**Branch:** `feat/statistics-page`  
**Status:** Ready for implementation. Architecture approved.  
**Tech Stack Assumption:** Bun, TypeScript, React (TSX), SQLite + Drizzle (or equivalent ORM). _Verify in Phase 0._

---

## 1. Mission & Scope

### In Scope

1. **New Page (`/statistics`):** A comprehensive analytics dashboard for selected channels.
2. **Data Persistence:** Migrate viewer samples and chat messages from in-memory arrays to SQLite so data survives server restarts.
3. **Refactoring (No Duplication):** Extract chart components and database query logic into shared, reusable modules so the existing Dashboard, the existing `stats` module, and the new Statistics page all use the same code.
4. **Streaming Calendar:** A GitHub-style contribution heatmap showing daily stream durations, intensity colors, and weekly goal completion (inspired by StreamSnipe).
5. **Visualizations:**
    - Summary Cards (Current Viewers, Total Messages, Active Chatters, Stream Hours).
    - Line Chart: Viewers over time.
    - Line Chart: Active Chatters over time.
    - Line Chart: Messages per second.
    - Table: Per-stream summary (Messages, Peak Viewers, Active Chatters).
    - Sankey Diagram: Users -> Channels, weighted by message count.
    - Streaming Calendar Heatmap.

### Out of Scope (DO NOT IMPLEMENT)

- ❌ Auth/Permissions (keep parity with existing dashboard).
- ❌ Pre-aggregated 1-second rollup tables (raw `GROUP BY` queries are fast enough).
- ❌ Backfilling historical messages from external APIs.
- ❌ UI redesigns of existing dashboard widgets (just extract them).

---

## 2. Pre-flight Reconnaissance (MANDATORY)

Before writing code, investigate the repo and answer these in the PR description:

1. **ORM/DB:** What does the repo use? (Drizzle, Prisma, `bun:sqlite`?)
2. **Existing Stats:** Where does `server/modules/stats` store viewer history currently?
3. **Capability Bus:** What is the exact API for the event bus? (`bus.emit`, `bus.request`?)
4. **Dashboard Chart:** What file holds the existing dashboard line chart? What library does it use?
5. **Page Registration:** How is the `dashboards` page registered in the router?
6. **Stream Events:** Does the `chat` module emit `stream.online` / `stream.offline` events?
7. **Chat Message Shape:** What are the field names for user ID, username, timestamp, body, and message ID?
8. **Migrations:** How are database migrations run? (`bun run db:migrate`?)

---

## 3. Architecture & File Structure

```
server/core/stats/                  ← NEW: Single source of truth for stats data
  ├── schema.ts                     (Drizzle tables)
  ├── repository.ts                 (All queries + writes)
  └── migrations/000X_stats.sql     (Migration file)

server/modules/stats/               ← MODIFIED: Becomes a thin service layer
  └── service.ts                    (Wraps repo, wires bus events)

shared/components/charts/           ← NEW: Extracted reusable UI
  ├── LineChart.tsx                 (Moved verbatim from dashboard)
  └── SankeyChart.tsx               (New, using ECharts or D3-Sankey)

server/pages/dashboards/modules/stats/
  └── frontend.tsx                  ← TEMPORARY SHIM → shared/LineChart.tsx
                                      (Delete at the end of Phase 5)

server/pages/statistics/            ← NEW PAGE
  ├── backend/index.ts              (Thin API: calls repo, returns JSON)
  ├── frontend/StatisticsPage.tsx   (Main layout)
  ├── frontend/StreamingCalendar.tsx (Heatmap component)
  ├── frontend/StreamSummaryTable.tsx
  └── index.ts                      (Page registration)
```

**The Golden Rule:** The dashboard widget and the new page must import the **same** `LineChart` component and call the **same** `repository.ts` methods. If you write a `GROUP BY` SQL statement inside a page's backend file, you are doing it wrong. Put it in the repository.

---

## 4. Database Schema

### `server/core/stats/schema.ts`

```ts
import {
    sqliteTable,
    integer,
    text,
    index,
    uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const streams = sqliteTable(
    "stats_streams",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        channelId: text("channel_id").notNull(),
        startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
        endedAt: integer("ended_at", { mode: "timestamp_ms" }), // Nullable (ongoing streams)
    },
    (t) => ({ chan: index("streams_chan").on(t.channelId, t.startedAt) }),
);

export const viewerSamples = sqliteTable(
    "stats_viewer_samples",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        channelId: text("channel_id").notNull(),
        streamId: integer("stream_id"), // Nullable
        ts: integer("ts", { mode: "timestamp_ms" }).notNull(),
        count: integer("count").notNull(),
    },
    (t) => ({ idx: index("viewer_idx").on(t.channelId, t.ts) }),
);

export const messages = sqliteTable(
    "stats_messages",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        channelId: text("channel_id").notNull(),
        streamId: integer("stream_id"), // Nullable
        externalId: text("external_id").notNull(), // Twitch/Kick message ID
        userId: text("user_id").notNull(),
        userName: text("user_name").notNull(),
        ts: integer("ts", { mode: "timestamp_ms" }).notNull(),
        body: text("body"),
    },
    (t) => ({
        dedupe: uniqueIndex("msg_dedupe").on(t.channelId, t.externalId), // Idempotency
        idx: index("msg_idx").on(t.channelId, t.ts),
        user: index("msg_user").on(t.channelId, t.userId),
    }),
);
```

**Non-Negotiable Rules:**

- `uniqueIndex('msg_dedupe')` ensures we don't double-count messages on restart. Use `.onConflictDoNothing()` for inserts.
- Do not store "active chatters" or "messages per second" as columns. Always calculate them via `COUNT(DISTINCT userId)` and `GROUP BY`.
- Streams can span midnight. Handle this in the calendar query.

---

## 5. Repository Layer (`server/core/stats/repository.ts`)

Implement the following methods. Do not put SQL anywhere else.

```ts
// Interface to implement:
class StatsRepository {
    // WRITES
    recordViewers(
        channelId: string,
        count: number,
        ts: Date,
        streamId?: number,
    ): Promise<void>;
    recordMessage(msg: {
        channelId: string;
        externalId: string;
        userId: string;
        userName: string;
        body: string;
        ts: Date;
        streamId?: number;
    }): Promise<void>;
    openStream(channelId: string): Promise<{ id: number }>;
    closeStream(streamId: number): Promise<void>;

    // READS (For Main Stats)
    viewerSeries(
        channelIds: string[],
        range: Range,
    ): Promise<Array<{ channelId: string; ts: number; count: number }>>;
    activeChatterSeries(
        channelIds: string[],
        range: Range,
        bucketMs = 60000,
    ): Promise<Array<{ channelId: string; bucket: number; chatters: number }>>;
    messageRateSeries(
        channelIds: string[],
        range: Range,
        bucketMs = 1000,
    ): Promise<Array<{ channelId: string; bucket: number; msgs: number }>>;
    streamSummary(
        channelIds: string[],
    ): Promise<
        Array<{
            channelId: string;
            streamId: number;
            messages: number;
            chatters: number;
            peakViewers: number;
        }>
    >;
    sankeyData(
        channelIds: string[],
        range: Range,
    ): Promise<{ nodes: any[]; links: any[] }>;
    summaryCards(
        channelIds: string[],
        range: Range,
    ): Promise<{
        currentViewers: number;
        totalMessages: number;
        activeChatters: number;
        streamHours: number;
    }>;

    // READS (For Calendar)
    dailyStreamHours(
        channelIds: string[],
        year: number,
    ): Promise<Array<{ date: string; hours: number; streams: number }>>;
}
```

_Note on `dailyStreamHours`:_ Ensure it handles ongoing streams by using `COALESCE(endedAt, unixepoch('now') * 1000)`. Ensure it groups by `DATE(startedAt / 1000, 'unixepoch')`.

---

## 6. API Endpoints

### 6.1 Main Statistics API

`GET /api/statistics?channels=a,b,c&from=<ISO>&to=<ISO>`

```ts
type StatisticsPayload = {
    cards: {
        currentViewers: number;
        totalMessages: number;
        activeChatters: number;
        streamHours: number;
    };
    viewers: Array<{ channelId: string; ts: number; count: number }>;
    chatters: Array<{ channelId: string; bucket: number; chatters: number }>;
    messageRate: Array<{ channelId: string; bucket: number; msgs: number }>;
    summary: Array<{
        channelId: string;
        streamId: number | null;
        messages: number;
        chatters: number;
        peakViewers: number;
    }>;
    sankey: {
        nodes: Array<{ id: string; name: string }>;
        links: Array<{ source: string; target: string; value: number }>;
    };
};
```

### 6.2 Calendar API

`GET /api/statistics/calendar?channels=a,b,c&year=2026`

```ts
type CalendarPayload = {
    year: number;
    days: Array<{ date: string; hours: number; streams: number }>; // e.g. "2026-02-15", 4.5, 2
    weeks: Array<{ weekIndex: number; daysStreamed: number }>; // For the circles at the bottom
};
```

_Rule:_ Days with 0 streams are omitted from the array to save bandwidth. The frontend handles empty states.

---

## 7. Frontend: The Streaming Calendar

**File:** `server/pages/statistics/frontend/StreamingCalendar.tsx`

### 7.1 UI/UX Requirements (Based on reference image)

- **Header:** Title "KDY STREAMUJE", Year Dropdown (e.g., 2026), Settings icon.
- **Grid:** 12 columns (Jan - Dec). 7 rows (Po, Út, St, Čt, Pá, So, Ne).
- **Cells:** Square boxes containing the day number. Background color changes based on hours streamed.
- **Color Intensity Scale (Pink Theme):**
    - `0 hours`: `#1a1a1a` (Dark grey/black)
    - `> 0 - 2h`: `#4a1525` (Darkest pink)
    - `2 - 6h`: `#7a1a3a`
    - `6 - 12h`: `#a61b4a`
    - `12 - 18h`: `#d41b5b`
    - `> 18h`: `#ff1a6b` (Brightest pink)
- **Bottom Indicators:** Below each month's column, there is a row of circles representing each week.
    - **Pink Circle:** "Splněný týden" (Completed week). Condition: `daysStreamed >= 4`.
    - **Grey Circle:** "Nesplněný" (Incomplete week).
    - **Half-filled Circle:** "Probíhá" (Current week).
- **Legend:**
    - Top: "Méně [color squares] Více"
    - Bottom: "Splněný týden = aspoň 4 dny po hodině vysílání" (Completed week = at least 4 days of at least 1 hour broadcast).

### 7.2 Implementation Strategy

Do **not** use a heavy chart library for this. Use standard HTML and CSS Grid.

1.  **Calculate Grid:** Iterate through the 12 months of the `year`. For each month, determine the days of the week.
2.  **Map Data:** Create a Map from the `days` API array: `Map<string, { hours, streams }>`.
3.  **Render Month:** Map out the weeks. Render a flex container for each week, containing 7 cells. Use `title` attribute on the cell for the tooltip (e.g., `title="15. Ún 2026: 4.5 hodin (2 streamy)"`).
4.  **Render Circles:** For each week column, check the `weeks` data from the API. If `weekIndex` matches, color it based on `daysStreamed >= 4`.

---

## 8. Frontend: Main Statistics Page Layout

**File:** `server/pages/statistics/frontend/StatisticsPage.tsx`

```tsx
export default function StatisticsPage() {
    const [channels, setChannels] = useState<string[]>([]);
    const [range, setRange] = useState<{
        from: Date;
        to: Date;
    }>(/* default last 24h */);
    const [data, setData] = useState<StatisticsPayload | null>(null);
    const [calendarData, setCalendarData] = useState<CalendarPayload | null>(
        null,
    );

    // Fetch data when channels/range change (useEffect)

    return (
        <div className="statistics-page">
            <header>
                <ChannelSelector value={channels} onChange={setChannels} />
                <RangeSelector value={range} onChange={setRange} />
            </header>

            {/* 1. Summary Cards */}
            <div className="stats-cards">
                <StatCard
                    label="Current Viewers"
                    value={data?.cards.currentViewers}
                />
                <StatCard
                    label="Total Messages"
                    value={data?.cards.totalMessages}
                />
                <StatCard
                    label="Active Chatters"
                    value={data?.cards.activeChatters}
                />
                <StatCard
                    label="Stream Hours"
                    value={data?.cards.streamHours}
                />
            </div>

            {/* 2. The Calendar (Usually full width) */}
            <StreamingCalendar data={calendarData} />

            {/* 3. Line Charts */}
            <div className="charts-grid">
                <LineChart title="Viewers over time" series={data?.viewers} />
                <LineChart title="Active Chatters" series={data?.chatters} />
                <LineChart title="Messages / sec" series={data?.messageRate} />
            </div>

            {/* 4. Table & Sankey */}
            <StreamSummaryTable rows={data?.summary} />
            <SankeyChart
                nodes={data?.sankey.nodes}
                links={data?.sankey.links}
            />
        </div>
    );
}
```

---

## 9. Phased Task List (Execution Order)

### Phase 1: Schema & Migration

- [ ] Implement `server/core/stats/schema.ts`.
- [ ] Run migration. Verify duplicate messages are ignored by the unique index.

### Phase 2: Repository

- [ ] Implement all methods in `server/core/stats/repository.ts` (Section 5).
- [ ] Write unit tests (`bun test server/core/stats`). Assert shapes match the API contract.

### Phase 3: Service Wrapper (Do not break existing stats)

- [ ] Update `server/modules/stats/service.ts`. It should now call the DB instead of in-memory arrays.
- [ ] Hook up `stream.online` / `stream.offline` to `repo.openStream` / `repo.closeStream`.
- [ ] Find where `chat` messages are ingested and add `repo.recordMessage(...)`. (Do not rewrite the ingestion logic, just add the DB call).
- [ ] Verify the existing dashboard still works with the new DB-backed stats.

### Phase 4: Extract Shared Charts

- [ ] Copy the existing line chart from the dashboard into `shared/components/charts/LineChart.tsx`.
- [ ] Update the dashboard's `frontend.tsx` to be a temporary shim: `export { LineChart as default } from '...'`.
- [ ] Create `shared/components/charts/SankeyChart.tsx` (Use ECharts or D3-Sankey, check `package.json` first).

### Phase 5: New Page & Calendar

- [ ] Implement `/api/statistics` and `/api/statistics/calendar` in `server/pages/statistics/backend/index.ts`.
- [ ] Implement `StreamingCalendar.tsx` using CSS Grid. Match the UI spec in Section 7.
- [ ] Implement `StatisticsPage.tsx` (Section 8).
- [ ] Register the page in the router.

### Phase 6: Cleanup

- [ ] Search for `dashboards/modules/stats/frontend` and replace all imports with `shared/components/charts/LineChart`.
- [ ] Delete the shim file.
- [ ] `bun run build && bun run typecheck` must be clean.

### Phase 7: Final Verification

- [ ] **Restart Survival:** Open `/statistics`, verify data. Kill server, `bun run start`, reload page. Data must persist.
- [ ] Select 2 channels. Verify calendar aggregates their hours.
- [ ] Verify weekly circles turn pink if 4+ days have > 1 hour of stream time.

---

## 10. Known Risks & Edge Cases

| Risk                        | Mitigation                                                                                                                                                                              |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stream spans midnight**   | The calendar SQL query must calculate duration and split it across days, OR assign the whole duration to the `startedAt` date. For v1, assign to `startedAt` date. Note this in the PR. |
| **Multi-channel selection** | If 2 channels stream at the same time, sum their hours. (e.g., 2h + 2h = 4h on that day). Do not try to merge overlapping timestamps in SQL for v1.                                     |
| **Timezone**                | Store all timestamps in UTC. The frontend should use the user's local timezone to render the calendar grid and check daily boundaries.                                                  |
| **Long Chat Histories**     | `stats_messages` grows fast. Add a nightly cron job in this PR: `DELETE FROM stats_viewer_samples WHERE ts < now - 30d`. Do not delete messages.                                        |
| **Missing Stream End**      | If `endedAt` is null (server crashed), use `COALESCE(endedAt, unixepoch('now') * 1000)` in the SQL queries.                                                                             |

---

## 11. Definition of Done

- [ ] All code builds and typechecks.
- [ ] PR description contains answers to Pre-flight Reconnaissance.
- [ ] PR includes a screenshot of the `/statistics` page showing all charts, the table, the Sankey diagram, and the **Streaming Calendar**.
- [ ] PR demonstrates data persistence across a server restart.
- [ ] The word `shim` does not exist in the final diff.
