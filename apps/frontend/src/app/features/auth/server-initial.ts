/** First letter of a Discord server name, shown when the server has no icon. */
export function serverInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.charAt(0).toUpperCase() : '?';
}
