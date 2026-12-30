// Runs before the first paint so the page never flashes in the wrong colours.
// "system" stores nothing and leaves color-scheme to the style sheet (light dark).
const systemDark = matchMedia('(prefers-color-scheme: dark)');
window.setTheme = (theme) => {
  const fixed = theme === 'light' || theme === 'dark';
  if (fixed) localStorage.setItem('theme', theme); else localStorage.removeItem('theme');
  document.documentElement.style.colorScheme = fixed ? theme : '';
  document.documentElement.classList.toggle('dark', fixed ? theme === 'dark' : systemDark.matches);
};
window.setTheme(localStorage.getItem('theme'));
systemDark.addEventListener('change', () => window.setTheme(localStorage.getItem('theme')));
