import type { Emoji, EmojiMartData } from '@emoji-mart/data';

export type TopicIcon = { icon: string; name: string };

export type TopicIconCategory = 'objects' | 'foods' | 'activity' | 'places' | 'nature' | 'symbols' | 'people' | 'flags';

type SearchableIcon = TopicIcon & { nameWords: string[]; words: string[] };

export type TopicIconLibrary = {
  categories: Record<string, TopicIcon[]>;
  icons: SearchableIcon[];
};

const toWords = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const toIcon = ({ name, keywords, skins }: Emoji): SearchableIcon => ({
  icon: skins[0].native,
  name,
  nameWords: toWords(name),
  words: toWords([name, ...keywords].join(' ')),
});

export const createTopicIconLibrary = ({ categories, emojis }: Pick<EmojiMartData, 'categories' | 'emojis'>) => {
  const groups = categories.map(({ id, emojis: ids }) => [id, ids.map((id) => toIcon(emojis[id]))] as const);
  return { categories: Object.fromEntries(groups), icons: groups.flatMap(([, icons]) => icons) };
};

export const loadTopicIconLibrary = async (): Promise<TopicIconLibrary> => {
  const { default: data } = (await import('@emoji-mart/data')) as unknown as { default: EmojiMartData };
  return createTopicIconLibrary(data);
};

export const searchTopicIcons = ({ icons }: TopicIconLibrary, query: string): TopicIcon[] => {
  const terms = toWords(query);
  if (terms.length === 0) {
    return [];
  }

  const matches = (words: string[]) => terms.every((term) => words.some((word) => word.startsWith(term)));
  const found = icons.filter(({ words }) => matches(words));
  return [
    ...found.filter(({ nameWords }) => matches(nameWords)),
    ...found.filter(({ nameWords }) => !matches(nameWords)),
  ];
};
