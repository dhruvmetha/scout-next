import StyleDictionary from 'style-dictionary';

const groups = {
  ColorRole: 'color',
  TypeRole: 'type',
  SpaceStep: 'space',
  RadiusRole: 'radius',
  ElevationRole: 'elevation',
  DurationRole: 'duration',
};

function cssBlock(selector, entries) {
  return `${selector} {\n${entries.map(([name, value]) => `  ${name}: ${value};`).join('\n')}\n}`;
}

function mediaBlock(query, block) {
  return `@media (${query}) {\n${block.split('\n').map((line) => `  ${line}`).join('\n')}\n}`;
}

const dictionary = new StyleDictionary({
  usesDtcg: true,
  source: ['src/tokens/{color,type,space,radius,elevation,motion,size,breakpoint,overlay}.json'],
  hooks: {
    formats: {
      'scout/css': ({ dictionary: { allTokens } }) => {
        const shared = [];
        const themes = { dark: [['color-scheme', 'dark']], light: [['color-scheme', 'light']] };
        const responsive = [];
        const durations = [];
        let reducedDuration;
        let split;

        for (const { path, name, $type, $value } of allTokens) {
          const [group, key, variant] = path;
          let value = $value;
          if ($type === 'duration') {
            value = `${$value.value}${$value.unit}`;
          } else if (variant === 'tracking') {
            value = $value === 0 ? 'normal' : `${$value}em`;
          } else if (group === 'font') {
            // Fontsource registers Inter under its variable font name.
            value = JSON.stringify(`${$value} Variable`);
          } else if (name === 'elevation-flat') {
            value = 'none';
          }

          if (group === 'responsive') {
            const prefix = key === 'reading' ? 'type' : 'component';
            responsive.push([`--${prefix}-${key}-size`, value]);
          } else if (group === 'reduced') {
            reducedDuration = value;
          } else if (variant === 'dark' || variant === 'light') {
            themes[variant].push([`--${group}-${key}`, value]);
          } else {
            const variable = group === 'font' ? '--type-font-family' : `--${name}`;
            shared.push([variable, value]);
            if (group === 'duration') {
              durations.push(variable);
            }
            if (name === 'breakpoint-split') {
              split = value;
            }
          }
        }

        if (split === undefined || reducedDuration === undefined) {
          throw new Error('The split breakpoint and reduced duration are required');
        }
        return [
          cssBlock(':root', shared),
          cssBlock(':root, [data-theme="dark"], [data-theme="system"]', themes.dark),
          cssBlock('[data-theme="light"]', themes.light),
          mediaBlock('prefers-color-scheme: light', cssBlock('[data-theme="system"]', themes.light)),
          mediaBlock(`min-width: ${split}`, cssBlock(':root', responsive)),
          mediaBlock('prefers-reduced-motion: reduce', cssBlock(':root', durations.map((name) => [name, reducedDuration]))),
        ].join('\n\n') + '\n';
      },
      'scout/roles': ({ dictionary: { allTokens } }) => Object.entries(groups).map(([type, group]) => {
        const roles = new Set(allTokens.filter(({ path }) => path[0] === group).map(({ path }) => path[1]));
        return `export type ${type} = ${[...roles].map((role) => JSON.stringify(role)).join(' | ')};`;
      }).join('\n') + '\n',
    },
  },
  platforms: {
    web: {
      transforms: ['name/kebab', 'size/rem', 'color/css', 'cubicBezier/css', 'shadow/css/shorthand'],
      buildPath: 'src/tokens/build/',
      files: [
        { destination: 'tokens.css', format: 'scout/css' },
        { destination: 'tokens.ts', format: 'scout/roles' },
      ],
    },
  },
});

await dictionary.buildAllPlatforms();
