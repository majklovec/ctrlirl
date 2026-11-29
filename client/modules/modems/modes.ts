/** ModemManager RAT names in generation order. */
export const RAT_ORDER = ["gsm", "umts", "lte", "nr5g"] as const;

const RAT_LABELS: Record<string, string> = {
    gsm: "2G (GSM)",
    umts: "3G (UMTS)",
    lte: "4G (LTE)",
    nr5g: "5G (NR)",
};

/** Generation tokens required by `--set-allowed-modes` and `--set-preferred-mode`. */
export const RAT_GEN: Record<string, string> = {
    gsm: "2g",
    umts: "3g",
    lte: "4g",
    nr5g: "5g",
};

/** Bit per RAT in a mode mask (bit position = generation order). */
export const RAT_BIT: Record<string, number> = Object.fromEntries(
    RAT_ORDER.map((rat, i) => [rat, 1 << i]),
);

export const ratBits = (rats: readonly string[]): number =>
    rats.reduce((bits, rat) => bits | (RAT_BIT[rat] ?? 0), 0);

export const ratsOf = (bits: number): string[] =>
    RAT_ORDER.filter((rat) => bits & RAT_BIT[rat]);

const RAT_ALIASES: Record<string, string> = {
    gsm: "gsm",
    umts: "umts",
    lte: "lte",
    nr5g: "nr5g",
    "2g": "gsm",
    "3g": "umts",
    "4g": "lte",
    "5g": "nr5g",
    "5gnr": "nr5g",
};

function splitModes(value: string | undefined): string[] {
    if (!value) return [];
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === "auto") return [];
    const rats = new Set<string>();
    for (const part of trimmed.split(/[|,]/)) {
        const rat = RAT_ALIASES[part.trim().toLowerCase()];
        if (rat) rats.add(rat);
    }
    return RAT_ORDER.filter((rat) => rats.has(rat));
}

/** The current allowed and preferred RAT modes from ModemManager properties. */
export function parseCurrentModes(
    detail: Record<string, string>,
): { allowed: string[]; preferred: string[] } {
    const raw = detail["modem.generic.current-modes"] ?? "";
    const allowed = raw.match(/allowed:\s*([^;]*)/)?.[1];
    const preferred = raw.match(/preferred:\s*([^;]*)/)?.[1];
    return { allowed: splitModes(allowed), preferred: splitModes(preferred) };
}

/** One accepted (allowed, preferred) RAT combination as bit masks. */
export interface ModeCombo {
    allowed: number;
    preferred: number;
}

/** Parse one ModemManager supported-modes entry into its bit masks. */
export function parseModeCombo(value: string): ModeCombo | null {
    const allowed = splitModes(value.match(/allowed:\s*([^;]*)/)?.[1]);
    if (!allowed.length) return null;
    return {
        allowed: ratBits(allowed),
        preferred: ratBits(
            splitModes(value.match(/preferred:\s*([^;]*)/)?.[1]),
        ),
    };
}

/** Return the exact (allowed, preferred) combinations reported by the modem. */
export function supportedCombinations(
    detail: Record<string, string>,
): ModeCombo[] {
    const combos: ModeCombo[] = [];
    for (const [key, value] of Object.entries(detail)) {
        if (!/^modem\.generic\.supported-modes\.value\[\d+\]$/.test(key))
            continue;
        const combo = parseModeCombo(value);
        if (combo) combos.push(combo);
    }
    return combos;
}

/** Derive supported RATs, falling back to the current mode when absent. */
export function supportedModes(detail: Record<string, string>): string[] {
    const set = new Set(
        supportedCombinations(detail).flatMap((combo) =>
            ratsOf(combo.allowed),
        ),
    );
    if (!set.size)
        for (const rat of parseCurrentModes(detail).allowed) set.add(rat);
    return RAT_ORDER.filter((rat) => set.has(rat));
}

/** Human label for a RAT token; the raw token when unknown. */
export const ratLabel = (rat: string): string => RAT_LABELS[rat] ?? rat;
