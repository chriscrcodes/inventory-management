<template>
  <div class="app">
    <header class="top-nav">
      <div class="nav-container">
        <div class="logo">
          <h1>{{ t("nav.companyName") }}</h1>
          <span class="subtitle">{{ t("nav.subtitle") }}</span>
        </div>
        <nav class="nav-tabs">
          <router-link to="/" :class="{ active: $route.path === '/' }">
            {{ t("nav.overview") }}
          </router-link>
          <router-link
            to="/inventory"
            :class="{ active: $route.path === '/inventory' }"
          >
            {{ t("nav.inventory") }}
          </router-link>
          <router-link
            to="/orders"
            :class="{ active: $route.path === '/orders' }"
          >
            {{ t("nav.orders") }}
          </router-link>
          <router-link
            to="/spending"
            :class="{ active: $route.path === '/spending' }"
          >
            {{ t("nav.finance") }}
          </router-link>
          <router-link
            to="/demand"
            :class="{ active: $route.path === '/demand' }"
          >
            {{ t("nav.demandForecast") }}
          </router-link>
          <router-link
            to="/restocking"
            :class="{ active: $route.path === '/restocking' }"
          >
            {{ t("nav.restocking") }}
          </router-link>
          <router-link
            to="/reports"
            :class="{ active: $route.path === '/reports' }"
          >
            {{ t("nav.reports") }}
          </router-link>
          <router-link
            to="/digital-twin"
            :class="{ active: $route.path === '/digital-twin' }"
            @mouseenter="prefetchTwin"
          >
            {{ t("nav.digitalTwin") }}
          </router-link>
        </nav>
        <LanguageSwitcher />
        <ThemeSwitcher />
        <ProfileMenu
          @show-profile-details="showProfileDetails = true"
          @show-tasks="showTasks = true"
        />
      </div>
    </header>
    <FilterBar />
    <main class="main-content">
      <router-view />
    </main>

    <ProfileDetailsModal
      :is-open="showProfileDetails"
      @close="showProfileDetails = false"
    />

    <TasksModal
      :is-open="showTasks"
      :tasks="tasks"
      @close="showTasks = false"
      @add-task="addTask"
      @delete-task="deleteTask"
      @toggle-task="toggleTask"
    />
  </div>
</template>

<script>
import { ref, onMounted, computed } from "vue";
import { api } from "./api";
import { useAuth } from "./composables/useAuth";
import { useI18n } from "./composables/useI18n";
import FilterBar from "./components/FilterBar.vue";
import ProfileMenu from "./components/ProfileMenu.vue";
import ProfileDetailsModal from "./components/ProfileDetailsModal.vue";
import TasksModal from "./components/TasksModal.vue";
import LanguageSwitcher from "./components/LanguageSwitcher.vue";
import ThemeSwitcher from "./components/ThemeSwitcher.vue";

export default {
  name: "App",
  components: {
    FilterBar,
    ProfileMenu,
    ProfileDetailsModal,
    TasksModal,
    LanguageSwitcher,
    ThemeSwitcher,
  },
  setup() {
    const { currentUser } = useAuth();
    const { t } = useI18n();
    const showProfileDetails = ref(false);
    const showTasks = ref(false);
    const apiTasks = ref([]);

    // Merge mock tasks from currentUser with API tasks
    const tasks = computed(() => {
      return [...currentUser.value.tasks, ...apiTasks.value];
    });

    const loadTasks = async () => {
      try {
        apiTasks.value = await api.getTasks();
      } catch (err) {
        console.error("Failed to load tasks:", err);
      }
    };

    const addTask = async (taskData) => {
      try {
        const newTask = await api.createTask(taskData);
        // Add new task to the beginning of the array
        apiTasks.value.unshift(newTask);
      } catch (err) {
        console.error("Failed to add task:", err);
      }
    };

    const deleteTask = async (taskId) => {
      try {
        // Check if it's a mock task (from currentUser)
        const isMockTask = currentUser.value.tasks.some((t) => t.id === taskId);

        if (isMockTask) {
          // Remove from mock tasks
          const index = currentUser.value.tasks.findIndex(
            (t) => t.id === taskId,
          );
          if (index !== -1) {
            currentUser.value.tasks.splice(index, 1);
          }
        } else {
          // Remove from API tasks
          await api.deleteTask(taskId);
          apiTasks.value = apiTasks.value.filter((t) => t.id !== taskId);
        }
      } catch (err) {
        console.error("Failed to delete task:", err);
      }
    };

    const toggleTask = async (taskId) => {
      try {
        // Check if it's a mock task (from currentUser)
        const mockTask = currentUser.value.tasks.find((t) => t.id === taskId);

        if (mockTask) {
          // Toggle mock task status
          mockTask.status =
            mockTask.status === "pending" ? "completed" : "pending";
        } else {
          // Toggle API task
          const updatedTask = await api.toggleTask(taskId);
          const index = apiTasks.value.findIndex((t) => t.id === taskId);
          if (index !== -1) {
            apiTasks.value[index] = updatedTask;
          }
        }
      } catch (err) {
        console.error("Failed to toggle task:", err);
      }
    };

    onMounted(loadTasks);

    // Warm the lazy Digital Twin chunk (three.js) on nav hover. Same specifier
    // as the route, so the browser/Vite reuse the one request.
    const prefetchTwin = () => {
      import("./views/DigitalTwin.vue").catch(() => {});
    };

    return {
      t,
      prefetchTwin,
      showProfileDetails,
      showTasks,
      tasks,
      addTask,
      deleteTask,
      toggleTask,
    };
  },
};
</script>

<style>
/*
 * Theme palette. Components reference these variables instead of hex values.
 * Light values are the original design-system colours; dark values were chosen
 * so every text/background pair below meets WCAG AA (4.5:1), most exceed 6:1.
 * The `-text` variants are for coloured text on a surface; `-fg` are for text
 * on a matching `-bg` / `-soft` badge fill.
 */
:root {
  color-scheme: light;
  --bg: #f8fafc;
  --surface: #ffffff;
  --surface-alt: #f8fafc;
  --surface-hover: #f1f5f9;
  --border: #e2e8f0;
  --border-strong: #cbd5e1;
  --border-subtle: #f1f5f9;
  --text: #0f172a;
  --text-2: #334155;
  --muted: #64748b;
  --muted-2: #94a3b8;
  --link: #2563eb;
  --primary: #2563eb;
  --primary-hover: #1d4ed8;
  --on-primary: #ffffff; /* text on --primary / --primary-gradient fills */
  --primary-gradient: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  --font-body:
    "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen,
    Ubuntu, Cantarell, sans-serif;

  --success-bg: #d1fae5;
  --success-soft: #f0fdf4;
  --success-fg: #065f46;
  --success-text: #059669;
  --success-border: #a7f3d0;
  --warning-bg: #fed7aa;
  --warning-soft: #fffbeb;
  --warning-fg: #92400e;
  --warning-text: #ea580c;
  --warning-border: #fcd34d;
  --danger-bg: #fecaca;
  --danger-soft: #fef2f2;
  --danger-fg: #991b1b;
  --danger-text: #dc2626;
  --danger-border: #fecaca;
  --info-bg: #dbeafe;
  --info-soft: #eff6ff;
  --info-fg: #1e40af;
  --info-border: #bfdbfe;
  --neutral-bg: #e0e7ff;
  --neutral-fg: #3730a3;

  --shadow: rgba(0, 0, 0, 0.06);
}

[data-theme="dark"] {
  color-scheme: dark; /* native selects, scrollbars and form controls follow the theme */
  --bg: #0b1220;
  --surface: #111a2c;
  --surface-alt: #16213a;
  --surface-hover: #1c2943;
  --border: #2a3753;
  --border-strong: #3d4d6b;
  --border-subtle: #1e2a42;
  --text: #f1f5f9;
  --text-2: #cbd5e1;
  --muted: #a3b1c6;
  --muted-2: #94a3b8;
  --link: #7db3fb;
  --primary: #2563eb; /* white text on it is 5.2:1 in both themes */
  --primary-hover: #1d4ed8;
  --on-primary: #ffffff;
  --primary-gradient: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  --font-body:
    "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen,
    Ubuntu, Cantarell, sans-serif;

  --success-bg: #0f3d2e;
  --success-soft: #0d2b21;
  --success-fg: #6ee7b7;
  --success-text: #34d399;
  --success-border: #14532d;
  --warning-bg: #4a2508;
  --warning-soft: #2b2008;
  --warning-fg: #fdba74;
  --warning-text: #fbbf24;
  --warning-border: #78350f;
  --danger-bg: #4c1318;
  --danger-soft: #2a1418;
  --danger-fg: #fca5a5;
  --danger-text: #f87171;
  --danger-border: #7f1d1d;
  --info-bg: #16294f;
  --info-soft: #12244a;
  --info-fg: #93c5fd;
  --info-border: #1e3a8a;
  --neutral-bg: #25235a;
  --neutral-fg: #a5b4fc;

  --shadow: rgba(0, 0, 0, 0.5);
}

/*
 * Mission Control: phosphor-green terminal. Near-black surfaces, green hairlines,
 * pale-green text. Statuses stay distinguishable from the green accent: success
 * is mint/teal, warning amber, danger red, info cyan. Every variable defined by
 * the other palettes is defined here so nothing falls back to light values.
 */
[data-theme="mission"] {
  color-scheme: dark;
  --bg: #040905;
  --surface: #09120b;
  --surface-alt: #0d1a10;
  --surface-hover: #12261a;
  --border: #1a4a28;
  --border-strong: #2b7d40;
  --border-subtle: #10281a;
  --text: #d9ffe8;
  --text-2: #b4e9c7;
  --muted: #7fc095;
  --muted-2: #6aa97f;
  --link: #39ff88;
  --primary: #39ff88;
  --primary-hover: #7dffae;
  --on-primary: #02150a; /* near-black text: white on bright green would be ~1.3:1 */
  --primary-gradient: #39ff88;
  --font-body:
    ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono",
    "Courier New", "Hiragino Kaku Gothic ProN", "Noto Sans JP", Meiryo,
    monospace;

  --success-bg: #0a3a33;
  --success-soft: #0a2a27;
  --success-fg: #7ff5de;
  --success-text: #2de2c4;
  --success-border: #136a5d;
  --warning-bg: #3d2a05;
  --warning-soft: #2a1f06;
  --warning-fg: #ffc857;
  --warning-text: #ffb62e;
  --warning-border: #7a5410;
  --danger-bg: #4a1016;
  --danger-soft: #2a1013;
  --danger-fg: #ffa0a0;
  --danger-text: #ff6b6b;
  --danger-border: #8a1f26;
  --info-bg: #0c3140;
  --info-soft: #0f2a1c; /* also the "selected" tint (active nav tab), so kept green-leaning */
  --info-fg: #86dcf5;
  --info-border: #17607a;
  --neutral-bg: #2b2547;
  --neutral-fg: #c9bdfd;

  --shadow: rgba(0, 0, 0, 0.7);
}

/*
 * Digital Twin factory cell states (colour here + a text label everywhere:
 * never colour alone). Single source: the DOM chips, the legend AND the 3D
 * lamps (themeBridge reads these variables) use them. They are the same in
 * the three themes on purpose: the 3D viewport is theme independent, so a
 * lamp looks the same everywhere. Desaturated mid-tones keep >= 3:1 as
 * indicators on every panel surface; chip text mixes them toward --text
 * (see TwinInspector / TwinFallback) to stay >= 4.5:1.
 */
:root,
[data-theme="dark"],
[data-theme="mission"] {
  --state-running: #4f9a3a;
  --state-idle: #7a8590;
  --state-starved: #4a7fb5;
  --state-blocked: #c08023;
  --state-down: #c0463f;
  --state-changeover: #7463a0;
}

/* Native form controls in app views: inherit theme instead of browser default white */
input,
select,
textarea {
  background-color: var(--surface);
  color: var(--text);
  border-color: var(--border-strong);
}

* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

body {
  font-family: var(--font-body);
  background: var(--bg);
  color: var(--text);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

.app {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.top-nav {
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.05);
  position: sticky;
  top: 0;
  z-index: 100;
}

.nav-container {
  max-width: 1600px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  padding: 0 2rem;
  height: 70px;
}

.nav-container > .nav-tabs {
  margin-left: auto;
  margin-right: 1rem;
}

.nav-container > .language-switcher,
.nav-container > .theme-switcher {
  margin-right: 0.5rem;
}

.nav-container > .theme-switcher {
  margin-right: 1rem;
}

.logo {
  display: flex;
  align-items: baseline;
  gap: 0.75rem;
}

.logo h1 {
  font-size: 1.375rem;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.025em;
}

.subtitle {
  font-size: 0.813rem;
  color: var(--muted);
  font-weight: 400;
  padding-left: 0.75rem;
  border-left: 1px solid var(--border);
}

.nav-tabs {
  display: flex;
  gap: 0.25rem;
}

.nav-tabs a {
  padding: 0.625rem 1.25rem;
  color: var(--muted);
  text-decoration: none;
  font-weight: 500;
  font-size: 0.938rem;
  border-radius: 6px;
  transition: all 0.2s ease;
  position: relative;
}

.nav-tabs a:hover {
  color: var(--text);
  background: var(--surface-hover);
}

.nav-tabs a.active {
  color: var(--link);
  background: var(--info-soft);
}

.nav-tabs a.active::after {
  content: "";
  position: absolute;
  bottom: -1px;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--primary);
}

/* With 7 tabs the header is wider than ~1500px of content: tighten it so the
   language, theme and profile controls stay on-screen at 1280px (no sideways
   page scroll). */
@media (max-width: 1500px) {
  .nav-container {
    padding: 0 1rem;
  }

  .nav-tabs a {
    padding: 0.625rem 0.75rem;
  }
}

.main-content {
  flex: 1;
  max-width: 1600px;
  width: 100%;
  margin: 0 auto;
  padding: 1.5rem 2rem;
}

.page-header {
  margin-bottom: 1.5rem;
}

.page-header h2 {
  font-size: 1.875rem;
  font-weight: 700;
  color: var(--text);
  margin-bottom: 0.375rem;
  letter-spacing: -0.025em;
}

.page-header p {
  color: var(--muted);
  font-size: 0.938rem;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 1.25rem;
  margin-bottom: 1.5rem;
}

.stat-card {
  background: var(--surface);
  padding: 1.25rem;
  border-radius: 10px;
  border: 1px solid var(--border);
  transition: all 0.2s ease;
}

.stat-card:hover {
  border-color: var(--border-strong);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.06);
}

.stat-label {
  color: var(--muted);
  font-size: 0.875rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 0.625rem;
}

.stat-value {
  font-size: 2.25rem;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.025em;
}

.stat-card.warning .stat-value {
  color: var(--warning-text);
}

.stat-card.success .stat-value {
  color: var(--success-text);
}

.stat-card.danger .stat-value {
  color: var(--danger-text);
}

.stat-card.info .stat-value {
  color: var(--link);
}

.card {
  background: var(--surface);
  border-radius: 10px;
  padding: 1.25rem;
  border: 1px solid var(--border);
  margin-bottom: 1.25rem;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
  padding-bottom: 0.875rem;
  border-bottom: 1px solid var(--border);
}

.card-title {
  font-size: 1.125rem;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.025em;
}

.table-container {
  overflow-x: auto;
}

table {
  width: 100%;
  border-collapse: collapse;
}

thead {
  background: var(--surface-alt);
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}

th {
  text-align: left;
  padding: 0.5rem 0.75rem;
  font-weight: 600;
  color: var(--text-2);
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

td {
  padding: 0.5rem 0.75rem;
  border-top: 1px solid var(--border-subtle);
  color: var(--text-2);
  font-size: 0.875rem;
}

tbody tr {
  transition: background-color 0.15s ease;
}

tbody tr:hover {
  background: var(--surface-alt);
}

.badge {
  display: inline-block;
  padding: 0.313rem 0.75rem;
  border-radius: 6px;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.025em;
}

.badge.success {
  background: var(--success-bg);
  color: var(--success-fg);
}

.badge.warning {
  background: var(--warning-bg);
  color: var(--warning-fg);
}

.badge.danger {
  background: var(--danger-bg);
  color: var(--danger-fg);
}

.badge.info {
  background: var(--info-bg);
  color: var(--info-fg);
}

.badge.increasing {
  background: var(--success-bg);
  color: var(--success-fg);
}

.badge.decreasing {
  background: var(--danger-bg);
  color: var(--danger-fg);
}

.badge.stable {
  background: var(--neutral-bg);
  color: var(--neutral-fg);
}

.badge.high {
  background: var(--danger-bg);
  color: var(--danger-fg);
}

.badge.medium {
  background: var(--warning-bg);
  color: var(--warning-fg);
}

.badge.low {
  background: var(--info-bg);
  color: var(--info-fg);
}

.loading {
  text-align: center;
  padding: 3rem;
  color: var(--muted);
  font-size: 0.938rem;
}

.error {
  background: var(--danger-soft);
  border: 1px solid var(--danger-border);
  color: var(--danger-fg);
  padding: 1rem;
  border-radius: 8px;
  margin: 1rem 0;
  font-size: 0.938rem;
}

/*
 * Mission Control character (non-colour). Kept as one global block so views need
 * no per-theme edits. !important is deliberate: scoped view styles (e.g.
 * `.btn[data-v-x]`) have the same specificity as these selectors and may load
 * later, and the theme must win without touching every component.
 * No scanlines or animation: readability and reduced-motion friendliness.
 */
[data-theme="mission"] input,
[data-theme="mission"] select,
[data-theme="mission"] textarea,
[data-theme="mission"] button {
  font-family: inherit; /* form controls do not inherit the body font by default */
}

[data-theme="mission"] .card,
[data-theme="mission"] .stat-card,
[data-theme="mission"] .badge,
[data-theme="mission"] .error,
[data-theme="mission"] .dropdown-menu,
[data-theme="mission"] button,
[data-theme="mission"] input,
[data-theme="mission"] select,
[data-theme="mission"] textarea,
[data-theme="mission"] [class*="modal"] {
  border-radius: 2px !important; /* sharp terminal corners */
}

[data-theme="mission"] .page-header h2,
[data-theme="mission"] .card-title,
[data-theme="mission"] .logo h1,
[data-theme="mission"] .stat-label,
[data-theme="mission"] h2,
[data-theme="mission"] h3 {
  text-transform: uppercase;
  letter-spacing: 0.12em;
}

[data-theme="mission"] .logo h1 {
  font-size: 1.125rem; /* tracked uppercase is wider; keep the header from overflowing */
}

/* Monospace + tracked caps is much wider than Inter: tighten the header so the
   theme and profile controls are not pushed off-screen at ~1280px. */
[data-theme="mission"] .nav-container {
  padding: 0 1rem;
}

[data-theme="mission"] .logo {
  gap: 0.5rem;
}

[data-theme="mission"] .logo h1 {
  font-size: 0.938rem;
  letter-spacing: 0.08em;
}

[data-theme="mission"] .subtitle {
  font-size: 0.688rem;
  padding-left: 0.5rem;
}

[data-theme="mission"] .nav-container > .nav-tabs {
  margin-right: 0.5rem;
  gap: 0;
}

[data-theme="mission"] .nav-tabs a {
  font-size: 0.719rem;
  padding: 0.625rem 0.5rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

[data-theme="mission"] .language-button,
[data-theme="mission"] .theme-button {
  padding: 0.4rem 0.5rem !important;
  font-size: 0.75rem !important;
  gap: 0.25rem !important;
}

[data-theme="mission"] .nav-container > .theme-switcher {
  margin-right: 0.5rem;
}

/* Monospace digits are ~25% wider than Inter's: a 14-character yen total at the
   default 2rem overflowed the 5-up KPI cards (clipped into the next card). Shrink
   big numeric values here only; light/dark are untouched. overflow-wrap is a
   last-resort so an even longer value wraps instead of bleeding out.
   Scoped to the pages that show long money totals (Overview KPIs, Finance and
   Reports stat cards); short counts elsewhere (Restocking, Orders) keep full size. */
[data-theme="mission"] .kpi-value,
[data-theme="mission"] .stats-grid-finance .stat-value,
[data-theme="mission"] .reports .stat-value {
  font-size: 1.125rem !important; /* scoped view rules tie on specificity */
  letter-spacing: -0.04em !important; /* tighter tracking so a 14-char yen total fits one line */
  overflow-wrap: anywhere;
}

/* Soft glow on the accent only: primary actions, focus, progress fills */
[data-theme="mission"] .place-order:not(:disabled),
[data-theme="mission"] .task-add-btn:not(:disabled),
[data-theme="mission"] .kpi-progress,
[data-theme="mission"] .category-bar,
[data-theme="mission"] .nav-tabs a.active::after {
  box-shadow: 0 0 8px rgba(57, 255, 136, 0.55);
}

[data-theme="mission"] input:focus,
[data-theme="mission"] select:focus,
[data-theme="mission"] textarea:focus {
  outline: none;
  border-color: var(--primary) !important;
  box-shadow:
    0 0 0 1px var(--primary),
    0 0 10px rgba(57, 255, 136, 0.45) !important;
}

/* Hard-coded blue fills would clash with the green accent: recolour the common ones */
[data-theme="mission"] .kpi-progress,
[data-theme="mission"] .category-bar,
[data-theme="mission"] .line-bar:not(.empty-bar),
[data-theme="mission"] .h-bar,
[data-theme="mission"] .bar {
  background: var(--primary) !important;
}

[data-theme="mission"] input[type="range"],
[data-theme="mission"] input[type="checkbox"] {
  accent-color: var(--primary);
}
/*
 * Digital Twin full view: DigitalTwin.vue adds `twin-immersive` to <body> while
 * it is mounted and in immersive mode (and removes it when leaving), so none of
 * this applies to other routes. The app header and the filter bar are hidden
 * (also the two-row phone header) and the page padding goes, so the twin can use
 * the whole window. A chip in the twin brings them back.
 */
body.twin-immersive .top-nav,
body.twin-immersive .filters-bar {
  display: none;
}

body.twin-immersive .main-content {
  max-width: none;
  padding: 0;
}

/* Narrow screens (phones, small tablets). The header (logo, 8 tabs, language,
   theme, profile) is ~1100px of content, which made every page scroll
   sideways. Below 900px it becomes two rows: logo + controls, then the tabs as
   one horizontally scrollable strip (no wrapping). Kept after the theme rules
   so the Mission Control header overrides do not win. Desktop widths are
   untouched (everything here is inside the media query). */
@media (max-width: 899px) {
  .top-nav {
    position: static; /* a two-row header would eat too much of a small screen */
  }

  .nav-container {
    flex-wrap: wrap;
    height: auto;
    padding: 0.5rem 1rem;
    row-gap: 0.375rem;
  }

  /* The logo takes what the controls leave and wraps to two lines if needed */
  .nav-container > .logo {
    order: 1;
    flex: 1 1 0;
    min-width: 0;
  }

  .nav-container > .language-switcher {
    order: 2;
    margin-left: 0.5rem;
    margin-right: 0.5rem;
  }

  .nav-container > .theme-switcher {
    order: 3;
    margin-right: 0.5rem;
  }

  .nav-container > .profile-menu {
    order: 4;
  }

  .nav-container > .nav-tabs {
    order: 5;
    flex: 1 0 100%;
    margin: 0;
    overflow-x: auto;
    overflow-y: hidden;
    white-space: nowrap;
    scrollbar-width: thin;
    -webkit-overflow-scrolling: touch;
  }

  .nav-tabs a {
    flex: none;
    white-space: nowrap;
  }

  .main-content {
    padding: 1rem;
  }

  /* Page grids that force two columns or a 300-450px minimum made the Overview,
     Inventory and Finance pages wider than a phone: stack them. !important
     because the pages' scoped rules load later with equal specificity. */
  .main-content .charts-grid,
  .main-content .two-column-grid,
  .main-content .order-health-container {
    grid-template-columns: minmax(0, 1fr) !important;
  }

  .main-content .search-box {
    min-width: 0 !important;
  }

  .main-content .chart-legend {
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
  }

  .main-content .transactions-table-container {
    overflow-x: auto;
  }

  /* The 12-month bar charts scroll inside their card instead of the page */
  .main-content .chart-area {
    min-width: 0;
    overflow-x: auto;
  }
}

/* Phones: the tagline would crowd the controls out of the first row */
@media (max-width: 599px) {
  .subtitle {
    display: none;
  }

  .logo h1 {
    font-size: 1.125rem;
  }

  /* Language and profile names shrink to icons; they stay in the accessibility
     tree (visually hidden, not display:none) so the buttons keep their names */
  .nav-container .language-label,
  .nav-container .profile-name {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
}
</style>
