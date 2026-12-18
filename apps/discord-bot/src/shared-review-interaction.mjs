// Component reviews edit their existing bot message, including validation feedback.
// Preserve method receivers: Discord interaction getters/methods belong to the original instance.
export function sharedReviewInteraction(interaction) {
  let current = {
    content: interaction.message?.content ?? "",
    components: interaction.message?.components ?? [],
    embeds: interaction.message?.embeds ?? [],
  };
  const edit = async (payload) => {
    const { flags, ...data } = payload;
    current = { ...current, ...data };
    return interaction.editReply(data);
  };
  const feedback = async (payload) => {
    if (!interaction.deferred && !interaction.replied)
      await interaction.deferUpdate();
    return edit({
      content: [payload.content, current.content]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 2000),
      components: payload.components ?? current.components,
      embeds: payload.embeds ?? current.embeds,
    });
  };
  return new Proxy(interaction, {
    get(target, key) {
      if (key === "editReply") return edit;
      if (key === "reply" || key === "followUp") return feedback;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
