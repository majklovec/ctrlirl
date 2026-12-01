/** Log wording of the uvc module's methods (registered by the backend). */
import type { LogWording } from "../../../shared/log_messages";
import { logTranslate, wording } from "../../../shared/log_messages";

const log: LogWording = {
	methods: {
		"uvc.set": wording("UVC", "Set", (p) =>
			logTranslate("mlog.done.uvc_set", { control: p.control }),
		),
	},
	sections: { uvc: "UVC" },
	labels: {
		UVC: "uvc.title",
	},
};

export default log;
