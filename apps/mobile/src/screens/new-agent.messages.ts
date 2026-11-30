import { defineMessages } from "../i18n/messages";

export const newAgentMessages = defineMessages("newAgent", {
  title: "New Agent",
  cancel: "Cancel",
  loading: "Checking your computers…",
  explain:
    "The new Agent runs on your computer and works out its name and role from your first request.",
  computer: "Computer",
  model: "Model",
  create: "Create Agent",
  retry: "Try Again",
  failed: "The Agent could not be created. Check that your computer is online.",
  noComputer: "No computer yet",
  noComputerBody: "Set up Linger on your computer first.",
  noModel: "No model ready",
  noModelBody: "Finish setting up a runtime in Linger on your computer.",
});
