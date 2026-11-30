/*
 * CLI arguments for the device client, its modules and the control server —
 * plain yargs. Each consumer declares its own options (yargs `Options`, plus
 * an optional `env` var name) and parses the shared process argv with them:
 *
 *   const args = cli({
 *       port: { type: "number", env: "API_PORT", default: 8085, coerce: integer(1, 65535) },
 *   }).parseSync();
 *
 * Resolution is CLI flag > env var > `default`: the env vars are handed to
 * yargs as a config object (`.config()`), which yargs ranks below the CLI and
 * above defaults, and which goes through the same type parsing, `coerce` and
 * `choices` validation as the CLI. Invalid values exit with code 2.
 *
 * Parsing is not strict: every consumer sees the whole argv, including the
 * other modules' options. An undeclared option is read as value-taking, so a
 * boolean option must be declared wherever a positional may follow it.
 */
import yargs, { type Argv, type Options } from "yargs";

/** The process tokens without the `bun script.ts` prefix. */
export const argv = Bun.argv.slice(2);

/** A yargs option backed by an env var. */
export type EnvOption = Options & { env?: string };

const TRUTHY_ENV = /^(1|true|yes|on)$/i;

/** The set env vars of `options` as a yargs config object (keyed by option name). */
const fromEnv = (options: Record<string, EnvOption>): Record<string, unknown> =>
    Object.fromEntries(
        Object.entries(options).flatMap(([key, opt]): [string, unknown][] => {
            const raw =
                opt.env === undefined ? undefined : process.env[opt.env];
            if (raw === undefined) return [];
            if (opt.type === "boolean")
                return [[key, TRUTHY_ENV.test(raw.trim())]];
            // An empty non-string env var (`PORT=`) means unset, not "invalid".
            if (raw === "" && opt.type !== "string") return [];
            return [[key, raw]];
        }),
    );

/** yargs `coerce` for a bounded integer option. */
export const integer =
    (min = 0, max = Number.MAX_SAFE_INTEGER) =>
    (value: number): number => {
        if (!Number.isInteger(value) || value < min || value > max)
            throw new Error(`${value} (expected an integer ${min}-${max})`);
        return value;
    };

/** yargs doesn't tell `coerce` its key: name the option in its errors. */
const namedCoerce = <O extends Record<string, EnvOption>>(options: O): O =>
    Object.fromEntries(
        Object.entries(options).map(([key, opt]) => {
            const coerce = opt.coerce;
            if (!coerce) return [key, opt];
            const named = (value: unknown) => {
                try {
                    return coerce(value);
                } catch (err) {
                    throw new Error(
                        `Invalid value for --${key}: ${err instanceof Error ? err.message : String(err)}`,
                    );
                }
            };
            return [key, { ...opt, coerce: named }];
        }),
    ) as O;

/** yargs over `args` (the process argv by default), without help/version and with `--no-x` kept literal. */
const parser = (args: readonly string[] = argv): Argv =>
    yargs([...args])
        .parserConfiguration({ "boolean-negation": false })
        .wrap(null)
        .help(false)
        .version(false)
        .fail((msg, err) => {
            console.error(msg ?? err?.message);
            process.exit(2);
        });

/** `parser()` with `options` declared and their env vars applied. */
export const cli = <O extends Record<string, EnvOption>>(
    options: O,
    args?: readonly string[],
) => parser(args).options(namedCoerce(options)).config(fromEnv(options));
