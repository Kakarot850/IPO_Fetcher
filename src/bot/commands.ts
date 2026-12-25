import type { Api } from 'grammy';

export const BOT_COMMANDS = [
  { command: 'open', description: 'Open Mainboard IPOs with live countdowns' },
  { command: 'upcoming', description: 'Mainboard IPOs opening soon' },
  { command: 'gmp', description: 'GMP leaderboard (Mainboard)' },
  { command: 'closed', description: 'Recently closed: allotment & listing' },
  { command: 'set', description: 'Admin: set GMP % (alias of /setgain)' },
  { command: 'setgain', description: 'Admin: minimum GMP % threshold' },
  { command: 'settings', description: 'Admin: mode, digests, auto-pin' },
  { command: 'help', description: 'How the bot works' },
];

export async function syncBotCommands(api: Pick<Api, 'setMyCommands'>): Promise<void> {
  await api.setMyCommands(BOT_COMMANDS);
  await api.setMyCommands(BOT_COMMANDS, { scope: { type: 'all_group_chats' } });
}
