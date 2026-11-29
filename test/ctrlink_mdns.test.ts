import { describe, expect, test } from "bun:test";
import { encodeName, parseRecords } from "../shared/ctrlink_mdns";

describe("mDNS record parsing", () => {
    test("skips questions and decodes answer records", () => {
        const service = "_ctrlirl-encoder._udp.local";
        const instance = `encoder.${service}`;
        const question = Buffer.concat([
            encodeName(service),
            Buffer.from([0, 12, 0, 1]),
        ]);
        const instanceName = encodeName(instance);
        const record = Buffer.alloc(10);
        record.writeUInt16BE(12, 0);
        record.writeUInt16BE(1, 2);
        record.writeUInt32BE(120, 4);
        record.writeUInt16BE(instanceName.length, 8);
        const header = Buffer.alloc(12);
        header.writeUInt16BE(1, 4);
        header.writeUInt16BE(1, 6);
        const packet = Buffer.concat([
            header,
            question,
            encodeName(service),
            record,
            instanceName,
        ]);

        const [parsed] = parseRecords(packet);

        expect(parsed).toBeDefined();
        expect(parsed?.name).toBe(service);
        expect(parsed?.type).toBe(12);
        expect(parsed?.rdata.equals(instanceName)).toBe(true);
    });
});
