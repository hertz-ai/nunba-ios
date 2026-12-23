/**
 * The shared screens set the status bar with React Native's <StatusBar
 * barStyle="light-content">.  On iOS that API only takes effect when
 * Info.plist sets UIViewControllerBasedStatusBarAppearance to NO; with YES
 * (the scaffold's value) the default dark style stayed, and the clock was
 * black on Nunba's black screens: invisible (iPhone 16 Pro, 2026-12-03).
 *
 * Source guard, not a behavioural test: it reads the plist text. The
 * behaviour was checked by hand on an iPhone 16 Pro on 2026-12-03; the
 * before/after table is in the description of #6.
 */
const fs = require('fs');
const path = require('path');

test('Info.plist lets React Native StatusBar set the status bar style', () => {
  const plist = fs.readFileSync(
    path.resolve(__dirname, '../ios/NunbaCompanion/Info.plist'), 'utf8');
  const m = plist.match(
    /<key>UIViewControllerBasedStatusBarAppearance<\/key>\s*<(true|false)\s*\/>/);
  expect(m).not.toBeNull();
  expect(m[1]).toBe('false');
});
