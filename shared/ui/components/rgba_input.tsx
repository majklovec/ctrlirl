import m from "mithril";

interface RgbaInputAttrs {
	value?: string;
	name?: string;
	showText?: boolean;
	oninput?: (event: { target: { name?: string; value: string } }) => void;
}

function parseRgba(value: string | undefined): { hex: string; alpha: number } {
	const fallback = { hex: "#000000", alpha: 1 };
	if (!value) return fallback;

	const match = value.match(
		/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/,
	);
	if (!match) return fallback;

	const [red, green, blue] = match.slice(1, 4).map(Number);
	const alpha = match[4] === undefined ? 1 : Number(match[4]);
	const hex = [red, green, blue]
		.map((channel) => channel.toString(16).padStart(2, "0"))
		.join("");
	return { hex: `#${hex}`, alpha };
}

const RgbaInput: m.Component<RgbaInputAttrs> = {
	view({ attrs }) {
		const { hex, alpha } = parseRgba(attrs.value || "rgba(0, 0, 0, 1)");

		const handleInput = (newHex: string, newAlpha: number) => {
			const oninput = attrs.oninput;
			if (!oninput) return;

			const red = Number.parseInt(newHex.slice(1, 3), 16);
			const green = Number.parseInt(newHex.slice(3, 5), 16);
			const blue = Number.parseInt(newHex.slice(5, 7), 16);
			oninput({
				target: {
					name: attrs.name,
					value: `rgba(${red}, ${green}, ${blue}, ${newAlpha})`,
				},
			});
		};

		return m(
			".rgba-input-container",
			{ style: { display: "inline-flex", alignItems: "center", gap: "8px" } },
			[
				m("input[type=color]", {
					value: hex,
					style: { cursor: "pointer" },
					oninput: (event: Event) =>
						handleInput((event.currentTarget as HTMLInputElement).value, alpha),
				}),
				m("input[type=range]", {
					min: 0,
					max: 1,
					step: 0.01,
					value: alpha,
					style: { width: "80px" },
					oninput: (event: Event) =>
						handleInput(
							hex,
							Number((event.currentTarget as HTMLInputElement).value),
						),
				}),
				attrs.showText !== false &&
					m(
						"span",
						{ style: { fontSize: "12px", fontFamily: "monospace" } },
						`${Math.round(alpha * 100)}%`,
					),
			],
		);
	},
};

export default RgbaInput;
