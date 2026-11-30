/** Log wording of the software_update module's methods (both the backend and the frontend register it). */
import {
	type LogWording,
	logTranslate,
	wording,
} from "../../../shared/log_messages";

const log: LogWording = {
	methods: {
		"update.start": wording(
			"Software Update",
			"Run",
			() => logTranslate("update.log.started"),
		),
	},
	reads: {
		"update.check": wording("Software Update", "Check", () =>
			logTranslate("update.log.checked"),
		),
		"update.status": wording("Software Update", "Status", () =>
			logTranslate("update.log.checked"),
		),
	},
	sections: { update: "Software Update" },
	labels: { "Software Update": "update.title" },
};

export default log;
