/*
 * Prometheus text rendering (exposition format 0.0.4).
 *
 * The control server renders the device snapshots (with `device_id`/`role`
 * stamped in via `extraLabels`) and its own registry to text; only the
 * server speaks Prometheus — devices push JSON snapshots.
 */
import type {
	HistogramSample,
	MetricSample,
	SummarySample,
} from "@shared/metrics/types";

/** Escape a label VALUE: `\`, `"`, `\n` per the exposition spec. */
export function escapeLabel(value: string): string {
	return value
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
		.replace(/\n/g, "\\n");
}

/** Escape a HELP line: only `\` and `\n` need escaping. */
function escapeHelp(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
}

/** `le` renders `Infinity` as `+Inf` (the exposition's infinity literal). */
function renderLe(le: number): string {
	return le === Infinity ? "+Inf" : String(le);
}

/** `{k="v",...}` with sorted keys; the empty set renders as `` (no braces). */
function labelString(labels: Record<string, string>): string {
	const keys = Object.keys(labels);
	if (keys.length === 0) return "";
	return `{${keys
		.sort()
		.map((k) => `${k}="${escapeLabel(labels[k])}"`)
		.join(",")}}`;
}

/** The `_sum`/`_count` lines a histogram's and a summary's share. */
function totalsLines(
	sample: HistogramSample | SummarySample,
	labels: Record<string, string>,
): string[] {
	return [
		`${sample.name}_sum${labelString(labels)} ${String(sample.sum)}`,
		`${sample.name}_count${labelString(labels)} ${String(sample.count)}`,
	];
}

/**
 * Render one sample as exposition lines, ending with a trailing newline.
 *
 * `extraLabels` are merged into the sample's labels to RENDER — the sample
 * object is never mutated — and they win on a key collision, so a device
 * cannot spoof the server-stamped identity labels.
 */
export function renderSample(
	sample: MetricSample,
	extraLabels: Record<string, string> = {},
): string {
	const labels = { ...sample.labels, ...extraLabels };
	const help = escapeHelp(sample.help);
	const out: string[] = [
		`# HELP ${sample.name} ${help}`,
		`# TYPE ${sample.name} ${sample.type}`,
	];
	switch (sample.type) {
		case "counter":
		case "gauge":
			out.push(`${sample.name}${labelString(labels)} ${String(sample.value)}`);
			break;
		case "histogram":
			for (const bucket of sample.buckets)
				out.push(
					`${sample.name}_bucket${labelString({ ...labels, le: renderLe(bucket.le) })} ${String(bucket.count)}`,
				);
			out.push(...totalsLines(sample, labels));
			break;
		case "summary":
			for (const q of sample.quantiles)
				out.push(
					`${sample.name}${labelString({ ...labels, quantile: String(q.q) })} ${String(q.value)}`,
				);
			out.push(...totalsLines(sample, labels));
			break;
	}
	return `${out.join("\n")}\n`;
}
