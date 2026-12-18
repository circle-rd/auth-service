<script setup lang="ts">
defineProps<{
  class?: string;
}>();
</script>

<template>
  <svg
    :class="$props.class"
    viewBox="0 0 72 30"
    xmlns="http://www.w3.org/2000/svg"
    role="img"
    aria-label="Stripe"
  >
    <text
      x="0"
      y="23"
      font-family="var(--font-sans), ui-sans-serif, system-ui, sans-serif"
      font-size="24"
      font-weight="700"
      font-style="italic"
      fill="#635BFF"
      letter-spacing="-0.5"
    >stripe</text>
  </svg>
</template>
