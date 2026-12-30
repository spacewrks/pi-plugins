// The mark of an interrupt, a raised hand: Google's Material Symbols "back_hand" (Apache-2.0), which Pi Roam's own icons
// for plugins don't include. Its frame is wider than the
// original's, so that it looks as large as they do.

const HAND =
	"M511-48q-72 0-134.5-31.5T269-166L48-434l25-26q17-18 42-21.5t46 9.5l127 74v-382q0-14 10.5-25t25.5-11q14 0 25 11t11 25v507l-166-97 137 165q34 42 81 64t101 21q97 0 164-71.5T744-363v-369q0-14 10.5-25t25.5-11q14 0 25 11t11 25v379q0 128-89 216.5T511-48Zm-71-432v-396q0-14 10.5-25t25.5-11q14 0 25 11t11 25v396h-72Zm152 0v-348q0-14 10.5-25t25.5-11q14 0 25 11t11 25v348h-72ZM469-300Z";

export function InterruptIcon() {
	return (
		<svg
			aria-hidden="true"
			fill="currentColor"
			focusable="false"
			height={20}
			viewBox="-88 -1036 1136 1136"
			width={20}
		>
			<path d={HAND} />
		</svg>
	);
}
