/**
 * A sentence whose only markup is `**bold**` — a scan's summary ("quality gate
 * **OK**"), the history comment that records it. The asterisks are there for
 * `history.md` and the tree's markdown tooltip; on the board they are shown as
 * bold rather than as literal characters. Nothing else is read as markup.
 */
export function BoldSpans({ text }: { text: string }) {
	return (
		<>
			{text.split(/\*\*([^*\n]+)\*\*/).map((part, index) =>
				index % 2 === 1 ? <strong key={index}>{part}</strong> : part
			)}
		</>
	);
}
