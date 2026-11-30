/*
 * Control-server logger: the shared Pino logger tagged `ctrlirl-server`,
 * so collected lines can tell device and server processes apart.
 */

import { logger as base } from "../shared/logger";

export const logger = base.child({ service: "ctrlirl-server" });
