import { loadTopicIconLibrary, searchTopicIcons } from '#lib/utils/topic-icons.ts';

describe('topic icons', () => {
  it('offers only icons the server accepts', async () => {
    const { icons } = await loadTopicIconLibrary();

    expect(icons.length).toBeGreaterThan(1500);
    expect(icons.filter(({ icon }) => icon.length > 16)).toEqual([]);
  });

  it('matches word beginnings and lists name matches first', async () => {
    const library = await loadTopicIconLibrary();
    const names = searchTopicIcons(library, 'car').map(({ name }) => name);

    expect(names[0]).toMatch(/\bcar/i);
    expect(names).toContain('Automobile');
    expect(names).not.toContain('Face Screaming in Fear');
  });

  it('needs every word of the query to match', async () => {
    const library = await loadTopicIconLibrary();

    expect(searchTopicIcons(library, ' Money  bag ').map(({ icon }) => icon)).toEqual(['💰']);
    expect(searchTopicIcons(library, 'zzzz')).toEqual([]);
    expect(searchTopicIcons(library, '  ')).toEqual([]);
  });
});
