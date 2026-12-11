import {
  ButtonStyle,
  ComponentType,
  SeparatorSpacingSize,
  TextInputStyle,
  type APIActionRowComponent,
  type APIButtonComponent,
  type APIChannelSelectComponent,
  type APIComponentInContainer,
  type APIComponentInMessageActionRow,
  type APIContainerComponent,
  type APILabelComponent,
  type APIMediaGalleryComponent,
  type APIMessageTopLevelComponent,
  type APIModalInteractionResponseCallbackData,
  type APIRoleSelectComponent,
  type APISectionComponent,
  type APISelectMenuOption,
  type APISeparatorComponent,
  type APIStringSelectComponent,
  type APITextDisplayComponent,
  type APITextInputComponent,
  type APIThumbnailComponent,
  type APIUserSelectComponent,
  ChannelType,
  SelectMenuDefaultValueType,
} from 'discord.js';

/**
 * Raw Components V2 builders. They return plain API JSON, so payloads compare and snapshot as
 * data. Modules normally use the kit (`ctx.ui`), which composes these.
 */

/** Discord's caps the builders enforce. */
export const LIMITS = {
  selectOptions: 25,
  buttonsPerRow: 5,
  customId: 100,
  buttonLabel: 80,
  optionLabel: 100,
  optionDescription: 100,
  placeholder: 150,
  modalTitle: 45,
  textInputLabel: 45,
  components: 40,
  textLength: 4000,
} as const;

export type ButtonTone = 'primary' | 'secondary' | 'success' | 'danger';

const BUTTON_STYLE: Record<ButtonTone, ButtonStyle.Primary | ButtonStyle.Secondary | ButtonStyle.Success | ButtonStyle.Danger> = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
};

function checkCustomId(customId: string): string {
  if (customId.length === 0 || customId.length > LIMITS.customId) {
    throw new RangeError(`custom_id must be 1–${LIMITS.customId} characters: ${customId}`);
  }
  return customId;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function text(content: string): APITextDisplayComponent {
  return { type: ComponentType.TextDisplay, content };
}

export function separator(options: { divider?: boolean; large?: boolean } = {}): APISeparatorComponent {
  return {
    type: ComponentType.Separator,
    divider: options.divider ?? true,
    spacing: options.large ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small,
  };
}

export interface ButtonInput {
  label: string;
  customId: string;
  tone?: ButtonTone;
  emoji?: string;
  disabled?: boolean;
}

export function button(input: ButtonInput): APIButtonComponent {
  return {
    type: ComponentType.Button,
    style: BUTTON_STYLE[input.tone ?? 'secondary'],
    label: cut(input.label, LIMITS.buttonLabel),
    custom_id: checkCustomId(input.customId),
    ...(input.emoji ? { emoji: { name: input.emoji } } : {}),
    ...(input.disabled ? { disabled: true } : {}),
  };
}

export function linkButton(label: string, url: string, disabled = false): APIButtonComponent {
  return {
    type: ComponentType.Button,
    style: ButtonStyle.Link,
    label: cut(label, LIMITS.buttonLabel),
    url,
    ...(disabled ? { disabled: true } : {}),
  };
}

export function row(
  ...components: APIComponentInMessageActionRow[]
): APIActionRowComponent<APIComponentInMessageActionRow> {
  if (components.length === 0 || components.length > LIMITS.buttonsPerRow) {
    throw new RangeError(`an action row holds 1–${LIMITS.buttonsPerRow} components`);
  }
  return { type: ComponentType.ActionRow, components };
}

export function thumbnail(url: string, description?: string): APIThumbnailComponent {
  return {
    type: ComponentType.Thumbnail,
    media: { url },
    ...(description ? { description } : {}),
  };
}

/** Text (1–3 blocks) with a button or thumbnail beside it. */
export function section(
  content: string | readonly string[],
  accessory: APIButtonComponent | APIThumbnailComponent,
): APISectionComponent {
  const blocks = typeof content === 'string' ? [content] : [...content];
  if (blocks.length === 0 || blocks.length > 3) {
    throw new RangeError('a section holds 1–3 text blocks');
  }
  return {
    type: ComponentType.Section,
    components: blocks.map(text),
    accessory,
  };
}

export function gallery(items: ReadonlyArray<{ url: string; description?: string }>): APIMediaGalleryComponent {
  return {
    type: ComponentType.MediaGallery,
    items: items.map((item) => ({
      media: { url: item.url },
      ...(item.description ? { description: item.description } : {}),
    })),
  };
}

export interface SelectOption {
  label: string;
  value: string;
  description?: string;
  emoji?: string;
  default?: boolean;
}

/**
 * Keeps at most 25 options (Discord's cap) and says how many were left out, so the caller can
 * tell the reader ("12 more on the website").
 */
export function capOptions<T>(items: readonly T[], max: number = LIMITS.selectOptions): { shown: T[]; hidden: number } {
  return { shown: items.slice(0, max), hidden: Math.max(0, items.length - max) };
}

export interface SelectInput {
  customId: string;
  placeholder: string;
  options: readonly SelectOption[];
  minValues?: number;
  maxValues?: number;
  disabled?: boolean;
  required?: boolean;
}

/** A string select. Throws on more than 25 options: cut the list with {@link capOptions}. */
export function stringSelect(input: SelectInput): APIStringSelectComponent {
  if (input.options.length === 0 || input.options.length > LIMITS.selectOptions) {
    throw new RangeError(`a select holds 1–${LIMITS.selectOptions} options, got ${input.options.length}`);
  }
  const options: APISelectMenuOption[] = input.options.map((option) => ({
    label: cut(option.label, LIMITS.optionLabel),
    value: option.value,
    ...(option.description ? { description: cut(option.description, LIMITS.optionDescription) } : {}),
    ...(option.emoji ? { emoji: { name: option.emoji } } : {}),
    ...(option.default ? { default: true } : {}),
  }));
  return {
    type: ComponentType.StringSelect,
    custom_id: checkCustomId(input.customId),
    placeholder: cut(input.placeholder, LIMITS.placeholder),
    options,
    ...(input.minValues !== undefined ? { min_values: input.minValues } : {}),
    ...(input.maxValues !== undefined ? { max_values: input.maxValues } : {}),
    ...(input.disabled ? { disabled: true } : {}),
    ...(input.required !== undefined ? { required: input.required } : {}),
  };
}

export interface EntitySelectInput {
  customId: string;
  placeholder: string;
  minValues?: number;
  maxValues?: number;
  disabled?: boolean;
  /** Ids shown as already picked. */
  defaults?: readonly string[];
}

function entityBase(input: EntitySelectInput) {
  return {
    custom_id: checkCustomId(input.customId),
    placeholder: cut(input.placeholder, LIMITS.placeholder),
    ...(input.minValues !== undefined ? { min_values: input.minValues } : {}),
    ...(input.maxValues !== undefined ? { max_values: input.maxValues } : {}),
    ...(input.disabled ? { disabled: true } : {}),
  };
}

/** Discord's own member picker; `ctx.values` holds the picked user ids. */
export function userSelect(input: EntitySelectInput): APIUserSelectComponent {
  return {
    type: ComponentType.UserSelect,
    ...entityBase(input),
    ...(input.defaults?.length
      ? { default_values: input.defaults.map((id) => ({ id, type: SelectMenuDefaultValueType.User as const })) }
      : {}),
  };
}

/** Discord's own role picker; `ctx.values` holds the picked role ids. */
export function roleSelect(input: EntitySelectInput): APIRoleSelectComponent {
  return {
    type: ComponentType.RoleSelect,
    ...entityBase(input),
    ...(input.defaults?.length
      ? { default_values: input.defaults.map((id) => ({ id, type: SelectMenuDefaultValueType.Role as const })) }
      : {}),
  };
}

/** Discord's own channel picker, text channels unless `types` says otherwise. */
export function channelSelect(input: EntitySelectInput & { types?: readonly ChannelType[] }): APIChannelSelectComponent {
  return {
    type: ComponentType.ChannelSelect,
    ...entityBase(input),
    channel_types: [...(input.types ?? [ChannelType.GuildText])],
    ...(input.defaults?.length
      ? { default_values: input.defaults.map((id) => ({ id, type: SelectMenuDefaultValueType.Channel as const })) }
      : {}),
  };
}

/** A string select alone in an action row, for a message. */
export function selectRow(input: SelectInput): APIActionRowComponent<APIComponentInMessageActionRow> {
  return row(stringSelect(input));
}

export function container(accentColor: number | undefined, components: APIComponentInContainer[]): APIContainerComponent {
  return {
    type: ComponentType.Container,
    ...(accentColor !== undefined ? { accent_color: accentColor } : {}),
    components,
  };
}

export type TopLevel = APIMessageTopLevelComponent;

// ── Modals ──────────────────────────────────────────────────────────────────

export interface TextFieldInput {
  customId: string;
  label: string;
  description?: string;
  paragraph?: boolean;
  required?: boolean;
  value?: string;
  placeholder?: string;
  minLength?: number;
  maxLength?: number;
}

/** A text input inside a label (the modal layout Discord recommends). */
export function textField(input: TextFieldInput): APILabelComponent {
  const component: APITextInputComponent = {
    type: ComponentType.TextInput,
    custom_id: checkCustomId(input.customId),
    style: input.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short,
    required: input.required ?? true,
    ...(input.value !== undefined ? { value: input.value } : {}),
    ...(input.placeholder ? { placeholder: cut(input.placeholder, 100) } : {}),
    ...(input.minLength !== undefined ? { min_length: input.minLength } : {}),
    ...(input.maxLength !== undefined ? { max_length: input.maxLength } : {}),
  };
  return {
    type: ComponentType.Label,
    label: cut(input.label, LIMITS.textInputLabel),
    ...(input.description ? { description: cut(input.description, 100) } : {}),
    component,
  };
}

/** A string select inside a label, for a modal. */
export function selectField(label: string, input: SelectInput, description?: string): APILabelComponent {
  return {
    type: ComponentType.Label,
    label: cut(label, LIMITS.textInputLabel),
    ...(description ? { description: cut(description, 100) } : {}),
    component: stringSelect(input),
  };
}

/** A modal of 1–5 labelled fields. */
export function modal(customId: string, title: string, fields: APILabelComponent[]): APIModalInteractionResponseCallbackData {
  if (fields.length === 0 || fields.length > 5) {
    throw new RangeError('a modal holds 1–5 fields');
  }
  return {
    custom_id: checkCustomId(customId),
    title: cut(title, LIMITS.modalTitle),
    components: fields,
  };
}
