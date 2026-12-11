/** Log wording of the dhcp_server module's methods (registered by both the backend and the frontend). */
import { type LogWording, wording } from "../../../shared/log_messages";

const log: LogWording = {
	methods: {
		"dhcp.start": wording("DHCP", "Start", "mlog.done.started"),
		"dhcp.stop": wording("DHCP", "Stop", "mlog.done.stopped"),
	},
	sections: { dhcp_server: "DHCP" },
	labels: { DHCP: "dev.dhcp.server_title" },
};

export default log;
