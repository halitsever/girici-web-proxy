<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

const { label, value } = defineProps<{ label: string; value: string }>();
const copied = ref(false);
const code = ref<HTMLElement | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

async function copy() {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // Without HTTPS or permission there is no clipboard, so the text is selected for the keyboard instead.
    if (code.value) getSelection()?.selectAllChildren(code.value);
    return;
  }
  copied.value = true;
  clearTimeout(timer);
  timer = setTimeout(() => (copied.value = false), 2000);
}
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <div class="flex items-center justify-between gap-3">
      <span class="text-[14px] font-medium">{{ label }}</span>
      <Button type="button" variant="outline" size="sm" :aria-label="`${t('mcp.copy')}: ${label}`" @click="copy">
        <span aria-live="polite">{{ copied ? t("mcp.copied") : t("mcp.copy") }}</span>
      </Button>
    </div>
    <pre
      dir="ltr"
      class="rounded-md border border-input bg-card px-3.5 py-3 font-mono text-[13px] leading-relaxed break-all whitespace-pre-wrap"
    ><code ref="code">{{ value }}</code></pre>
  </div>
</template>
