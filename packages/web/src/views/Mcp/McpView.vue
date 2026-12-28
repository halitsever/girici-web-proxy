<script setup lang="ts">
import { LockKeyhole } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { lang, t } from "@/lib/i18n";
import { claudeCommand, configJson, fetchMcp, mcpAddress, setMcp, type McpState } from "@/lib/mcp";
import CopyBlock from "./CopyBlock.vue";

const state = ref<McpState | null>(null);
// Kept in memory only, so it is gone once the page closes.
const currentPassword = ref("");
const error = ref("");
const busy = ref(false);

const address = mcpAddress(window.location.origin);
const created = computed(() => {
  const at = state.value?.createdAt;
  return at ? new Intl.DateTimeFormat(lang.value, { dateStyle: "long" }).format(at) : null;
});

async function onSet(enabled: boolean) {
  error.value = "";
  if (!currentPassword.value) {
    error.value = t("error.passwordFirst");
    return;
  }
  busy.value = true;
  try {
    state.value = await setMcp(enabled, currentPassword.value);
  } catch (e) {
    error.value = e instanceof Error ? e.message : t("error.mcpSave");
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  try {
    state.value = await fetchMcp();
  } catch (e) {
    error.value = e instanceof Error ? e.message : t("error.mcpLoad");
  }
});
</script>

<template>
  <div class="mx-auto flex w-full max-w-[760px] flex-col gap-12 px-5" style="padding-top: clamp(24px, 6vh, 56px)">
    <div>
      <h1 class="text-[clamp(28px,4vw,40px)] leading-tight font-semibold tracking-[-0.04em]">{{ t("mcp.title") }}</h1>
      <p class="mt-2 text-[15px] text-muted-foreground">{{ t("mcp.lead") }}</p>
    </div>

    <section class="flex flex-col gap-5">
      <h2 class="text-[22px] font-semibold tracking-[-0.02em]">{{ t("mcp.token") }}</h2>
      <div class="flex items-start gap-4 rounded-2xl border border-[#2c3a66] bg-[#0f1733] p-5">
        <span class="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gi-brand/15 text-[#6e90ff]">
          <LockKeyhole class="h-4 w-4" aria-hidden="true" />
        </span>
        <div class="min-w-0 flex-1">
          <label class="flex flex-col gap-2 text-[14px] font-medium">
            {{ t("account.currentPassword") }}
            <Input v-model="currentPassword" type="password" autocomplete="current-password" />
          </label>
          <p class="mt-2 text-[13px] text-muted-foreground">{{ t("account.currentPasswordHelp") }}</p>
        </div>
      </div>
      <div class="flex flex-col gap-5 rounded-2xl border border-border bg-gi-panel p-5">
        <Alert v-if="error" variant="destructive">
          <AlertDescription>{{ error }}</AlertDescription>
        </Alert>
        <template v-if="state?.token">
          <CopyBlock :label="t('mcp.newToken')" :value="state.token" />
          <p class="text-[14px] text-gi-success" role="status">{{ t("mcp.once") }}</p>
        </template>
        <p v-if="state" class="text-[14px] text-muted-foreground">
          {{ created ? t("mcp.on", { date: created }) : t("mcp.off") }}
        </p>
        <div class="flex flex-wrap justify-end gap-2">
          <Button v-if="created" type="button" variant="outline" size="sm" :disabled="busy" @click="onSet(false)">
            {{ t("mcp.remove") }}
          </Button>
          <Button type="button" size="sm" :disabled="busy || !state" @click="onSet(true)">
            {{ created ? t("mcp.renew") : t("mcp.create") }}
          </Button>
        </div>
      </div>
    </section>

    <section class="flex flex-col gap-5">
      <div>
        <h2 class="text-[22px] font-semibold tracking-[-0.02em]">{{ t("mcp.connect") }}</h2>
        <p v-if="!state?.token" class="mt-1 text-[14px] text-muted-foreground">{{ t("mcp.connectHelp") }}</p>
      </div>
      <div class="flex flex-col gap-6 rounded-2xl border border-border bg-gi-panel p-5">
        <CopyBlock :label="t('mcp.address')" :value="address" />
        <CopyBlock label="Claude Code" :value="claudeCommand(address, state?.token)" />
        <CopyBlock :label="t('mcp.otherApps')" :value="configJson(address, state?.token)" />
      </div>
      <p class="text-[13px] text-muted-foreground">{{ t("mcp.limits") }}</p>
    </section>
  </div>
</template>
