<script setup lang="ts">
import { MCP_PAGE_PATH } from "@girici/engine/shared";
import { LogIn, Plug, Search, SlidersHorizontal, User } from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { getAuthState } from "@/lib/auth";
import { LOGIN_PATH } from "@/router";
import { t, type TextKey } from "@/lib/i18n";
import BrandMark from "./BrandMark.vue";

const route = useRoute();
// A visitor on a public instance has no account here, only the admin's way in.
const authed = ref(true);
const tabs = computed<Array<{ to: string; label: TextKey; icon: typeof Search }>>(() => [
  { to: "/", label: "nav.browse", icon: Search },
  { to: "/settings", label: "nav.settings", icon: SlidersHorizontal },
  ...(authed.value
    ? ([
        { to: MCP_PAGE_PATH, label: "nav.mcp", icon: Plug },
        { to: "/account", label: "nav.account", icon: User },
      ] as const)
    : ([{ to: LOGIN_PATH, label: "login.submit", icon: LogIn }] as const)),
]);

const nav = ref<HTMLElement | null>(null);
const bar = ref<{ left: number; width: number } | null>(null);

/** The logo's route bar slides under whichever page is open. */
function place() {
  const link = nav.value?.querySelector<HTMLElement>('[aria-current="page"]');
  bar.value = link ? { left: link.offsetLeft + 10, width: link.offsetWidth - 20 } : null;
}

watch(
  () => route.path,
  async () => {
    authed.value = (await getAuthState().catch(() => null))?.authed ?? true;
    await nextTick();
    place();
  },
  { immediate: true },
);
onMounted(() => {
  place();
  // Fonts can load after the first measure and change the widths.
  void document.fonts?.ready.then(place);
  window.addEventListener("resize", place);
});
onBeforeUnmount(() => window.removeEventListener("resize", place));
</script>

<template>
  <header class="sticky top-0 z-20 border-b border-[#161b2c] bg-background/80 backdrop-blur-md">
    <div class="mx-auto flex h-16 max-w-[1120px] items-center justify-between gap-3 px-5">
      <RouterLink to="/" class="brand no-underline">
        <BrandMark />
      </RouterLink>
      <nav ref="nav" class="relative flex h-full shrink-0 items-stretch gap-1 sm:gap-2">
        <RouterLink
          v-for="tab in tabs"
          :key="tab.to"
          :to="tab.to"
          class="relative inline-flex flex-col items-center justify-center gap-1 px-1.5 text-[11px] font-medium no-underline transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-6px] focus-visible:outline-ring sm:flex-row sm:gap-2 sm:px-2.5 sm:text-[14px]"
          :class="route.path === tab.to ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'"
          :aria-current="route.path === tab.to ? 'page' : undefined"
        >
          <component :is="tab.icon" class="h-4 w-4" aria-hidden="true" />
          {{ t(tab.label) }}
        </RouterLink>
        <span
          v-if="bar"
          class="pointer-events-none absolute -bottom-px h-[3px] rounded-full bg-gi-brand shadow-[0_0_12px_rgba(61,107,255,0.8)] transition-[left,width] duration-500 ease-[cubic-bezier(0.2,0.7,0.2,1)] motion-reduce:transition-none"
          :style="{ left: `${bar.left}px`, width: `${bar.width}px` }"
          aria-hidden="true"
        />
      </nav>
    </div>
  </header>
</template>

<style scoped>
/* The mark turns like a door when you point at it. */
.brand :deep(img) {
  transition: transform 0.5s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.brand:hover :deep(img) {
  transform: rotate(-200deg);
}
@media (prefers-reduced-motion: reduce) {
  .brand :deep(img) {
    transition: none;
  }
}
</style>
