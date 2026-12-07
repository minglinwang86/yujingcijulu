/** 行内标记：`术语`（意语术语标签）、**强调**、*斜体* 与 [文字](https://…) 链接；其余原样输出为文本。 */
const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;

export function inlineNote(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    fragment.append(text.slice(end, match.index));
    const [, term, strong, emphasis, label, href] = match;
    let styled: HTMLElement;
    if (term !== undefined) {
      styled = document.createElement('code');
      styled.className = 'it-term';
      styled.textContent = term;
    } else if (strong !== undefined || emphasis !== undefined) {
      styled = document.createElement(strong !== undefined ? 'strong' : 'em');
      styled.textContent = strong ?? emphasis ?? '';
    } else {
      const link = document.createElement('a');
      link.href = href ?? '';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = label ?? '';
      styled = link;
    }
    fragment.append(styled);
    end = match.index + match[0].length;
  }
  fragment.append(text.slice(end));
  return fragment;
}
