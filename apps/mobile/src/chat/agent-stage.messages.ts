import { defineMessages } from "../i18n/messages";

export const chatStageMessages = defineMessages("chatStage", {
  recordMeeting: "Record a meeting",
  about: "About {name}",
  members: { one: "{count} member", other: "{count} members" },
  cannotRunTasks: "Can't run tasks right now",
  lastRunAborted: "The last reply didn't finish",
});
