import { commandHelp } from "./process";

export type SrtlaMode = "classic" | "enhanced";
export const SRTLA_MODES: readonly SrtlaMode[] = ["classic", "enhanced"];

export interface SrtlaOptions {
	mode?: SrtlaMode;
	quality?: boolean;
}

export interface SrtlaSendCapabilities {
	controlSocket: boolean;
	mode: boolean;
	quality: boolean;
}

/** Older builds (including BELABOX's C binary) accept none of these flags. */
export async function srtlaSendCapabilities(
	bin: string,
): Promise<SrtlaSendCapabilities> {
	const help = await commandHelp(bin);
	return {
		controlSocket: help.includes("--control-socket"),
		mode: help.includes("--mode"),
		quality: help.includes("--no-quality"),
	};
}

export function srtlaSendFlags(
	caps: SrtlaSendCapabilities,
	opts: SrtlaOptions,
	controlSocket?: string,
): string[] {
	const flags: string[] = [];
	if (controlSocket && caps.controlSocket)
		flags.push("--control-socket", controlSocket);
	if (caps.mode && opts.mode) flags.push("--mode", opts.mode);
	if (caps.quality && opts.quality === false) flags.push("--no-quality");
	return flags;
}
