export async function loadHegel() {
  const [hegel, gs] = await Promise.all([
    import('@hegeldev/hegel'),
    import('@hegeldev/hegel/generators'),
  ]);
  return { hegel, gs };
}
