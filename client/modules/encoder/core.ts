/* The bound core bag and the module's persisted config sections. */
import type { ModuleCore } from "../../backend/module_core";
import type { CeraConfig, EncoderConfig, SrtlaConfig } from "./types";

/** Bound at discovery and re-bound at start; a live binding for the other files. */
export let core: ModuleCore;

export function bindCore(c: ModuleCore): void {
    core = c;
}

/** The module's sections of the config file (`core.state.data`). */
export interface EncoderData {
    /** The last used encoder config (restored by autostart and the UI form). */
    encoder?: EncoderConfig;
    /** The SRTLA stream (receiver + scheduler options) of the encoder's SRTLA sink. */
    stream?: SrtlaConfig;
    /** @deprecated Legacy target, adopted into `stream` at start. */
    streamTarget?: {
        listenPort?: string;
        remoteHost: string;
        remotePort: string;
    };
    /** Bitrate-control tuning; legacy key kept for saved device settings. */
    ceracoder?: CeraConfig;
    /** Imported GitHub pipeline repositories ("owner/repo"), sorted. */
    pipelineRepositories?: string[];
}

export const data = (): EncoderData => core.state.data as EncoderData;
