/** Prompts that broke (or could break) a command line somewhere: each must reach the program byte for byte. */
export const NASTY_PROMPTS = [
  'say "hello" to \'everyone\'',
  'a \\"quoted\\" word',
  'ends with a backslash\\',
  'line one\nline two',
  'line one\r\nline two',
  '%PATH% and !x! and %%',
  '$HOME ${PATH} $(id) `whoami`',
  'a; b & c | d < e > f && g || h',
  '*.ts ? [ab] ~ {x,y}',
  'emoji 🚀 and CJK 漢字テスト',
  '',
  ' leading and trailing spaces ',
  '-n',
  'x'.repeat(30 * 1024)
]
