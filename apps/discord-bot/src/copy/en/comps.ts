/** Copy of the comps module: `/build view` (public, server language) and `/comp view`. */
export const comps = {
  build: {
    command: {
      description: 'Builds',
    },
    view: {
      description: 'Show a build with all its items in one image',
      options: {
        name: 'Full name: Name Category Creator, without dashes',
      },
    },
    area: 'Builds',
    title: '{name} · {role}',
    meta: 'Category **{category}** · created by **{creator}**',
    metaNoCategory: 'Created by **{creator}**',
    image: 'Items of {name}',
    items: '**Items**',
    item: '**{slot}** {item}',
    noItems: 'This build has no items yet.',
    notFoundTitle: 'Build not found',
    notFoundBody: 'Write the full name as `Name Category Creator`, without dashes, or pick it from the list.',
    manyTitle: 'More than one build matches',
    loadout: {
      main: 'Main',
      swap: 'Swap',
    },
  },
  comp: {
    command: {
      description: 'Comps',
    },
    view: {
      description: 'Show a comp and its builds',
      options: {
        name: 'Comp name',
      },
    },
    title: '{name} · {players}',
    meta: 'Category **{category}** · created by **{creator}**',
    metaNoCategory: 'Created by **{creator}**',
    empty: 'This comp has no builds yet.',
    notFoundTitle: 'Comp not found',
    notFoundBody: 'Check the name, or pick the comp from the list.',
    manyTitle: 'More than one comp matches',
    players: { one: '{count} player', other: '{count} players' },
  },
  pick: 'Pick one from the list, or write its full name:',
  more: '…and {count} more.',
  slot: {
    head: 'Head',
    armor: 'Armor',
    shoes: 'Shoes',
    weapon: 'Weapon',
    off_hand: 'Off-hand',
    cape: 'Cape',
    bag: 'Bag',
    mount: 'Mount',
    food: 'Food',
    potion: 'Potion',
  },
} as const;
