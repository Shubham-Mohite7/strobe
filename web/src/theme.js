// Theme switching functionality

const THEMES = ['dark', 'light', 'high-contrast'];
let currentThemeIndex = 0;

// Load saved theme from localStorage or default to dark
function loadTheme() {
  const savedTheme = localStorage.getItem('strobe-theme');
  if (savedTheme && THEMES.includes(savedTheme)) {
    currentThemeIndex = THEMES.indexOf(savedTheme);
    applyTheme(savedTheme);
  } else {
    applyTheme('dark');
  }
}

// Apply theme to document
function applyTheme(theme) {
  if (theme === 'dark') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', theme);
  }
  localStorage.setItem('strobe-theme', theme);
}

// Cycle through themes
function toggleTheme() {
  currentThemeIndex = (currentThemeIndex + 1) % THEMES.length;
  const newTheme = THEMES[currentThemeIndex];
  applyTheme(newTheme);
}

// Initialize theme on load
loadTheme();

// Export for use in other modules
export { toggleTheme };
