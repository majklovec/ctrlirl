/* Canonical provider order for dry-run rendering. Unlisted providers are
 * appended alphabetically. */
export const DRY_ORDER: readonly string[] = [
    "packages",
    "overlay",
    "udev",
    "sysctl",
    "firewall",
    "systemd",
    "hooks",
];

export interface DryGroup {
    provider: string;
    artifacts: import("./provider").DryArtifact[];
}
