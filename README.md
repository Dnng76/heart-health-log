# Heart Health Log

A small app for recording the readings from a home blood pressure monitor every day (an upper-arm monitor such as an Omron, which shows SYS, DIA and PULSE). Cholesterol test results can be added too. It runs in any modern browser, has no install step, and needs no internet connection.

## Open it

Double-click the **Heart Health Log** shortcut on your desktop, or `index.html` in this folder. It opens in your default browser (Opera, Edge, Chrome, Firefox and Safari all work).

Each browser keeps its own readings, so keep using the same browser.

## What it does

- **Log a reading:** the form is laid out like the monitor's screen. Copy **SYS**, **DIA** and **PULSE** in the same order. The date and time fill in automatically, and you can add a note. You can log more than one reading a day.
- **Monitor symbols:** tick **Irregular heartbeat** or **Body movement** if the monitor showed that symbol. Marked readings get the symbol in the history table and on the graphs. If the movement symbol shows, rest a minute and measure again. If the irregular heartbeat symbol keeps appearing, tell your doctor.
- **Cholesterol (optional):** open the folded **Cholesterol** section to add total, LDL, HDL and triglycerides from a cholesterol test, in mg/dL or mmol/L. The cholesterol graph, summary and table columns appear once you've logged some.
- **Categories:** each blood pressure reading is labeled Normal, Elevated, High stage 1, High stage 2 or Hypertensive crisis (adult AHA/ACC ranges). Cholesterol values outside the healthy range are flagged in the history table. Readings above 180/120 show a safety notice.
- **Summary:** your latest and average blood pressure, the change from the previous period, your average pulse, your latest cholesterol (if any), and your daily logging streak.
- **Daily blood pressure graph:** one bar per day, from DIA at the bottom to SYS at the top. Each bar is colored by level: green normal, yellow elevated or low, orange high stage 1, red high stage 2. Dashed lines mark the healthy limits (120 and 80), and the numbers are printed on the bars. Days with several readings show the average. Hover over or tap a day to see every reading from that day. The 1-year and "All" views group bars by week.
- **Pulse graph:** every reading's pulse over time.
- Before your first reading, the daily graph shows a faint example of what it will look like.
- **Date range:** 7, 30 or 90 days, 1 year, or all. The range applies to the summary, the charts and the history table.
- **Edit or delete** any reading from the history table.
- **Download CSV** (opens in Excel or Google Sheets), **Back up** (a JSON file), **Restore / import** (either file type; duplicates are skipped) and **Print report** (for appointments).
- **Light and dark mode:** use the **Auto / Light / Dark** switch at the top right. Auto follows your phone's or computer's own setting. Your choice is remembered, and the new theme spreads out in a circle from the button you click.
- **Animations and effects:**
  - The heart logo beats at the pulse from your latest reading.
  - The daily bars grow in one after another. The pulse and cholesterol lines trace in like an ECG sweep, with a slow ripple on your newest reading.
  - The monitor panel has a slow glass sheen, its digits glow as you type, and saving sends a heartbeat trace across it in the reading's level color.
  - Today's bar on the daily graph glows softly, and ticking a monitor symbol makes it beat.
  - The summary numbers count up when they change.
  - Saving a reading sends up a burst of floating hearts. Streak milestones (3, 7, 14, 30 days and more) bring a confetti shower.
  - A crisis-range reading gets no celebration. Its safety notice slides in instead.
  - Smaller touches: button ripples, a sliding range selector, rows that fade out when deleted, and a shake on fields that need fixing.

  Click **Effects** in the header to turn all of this off. It starts off if your computer is set to reduce motion.

## Where your data lives

Readings are saved in this browser's local storage on this computer, and nothing is uploaded anywhere. That means:

- Another browser, or another computer, starts empty. Use **Back up** and **Restore / import** to move your data.
- Clearing your browser's site data erases your readings. Use **Back up** now and then.

The ranges shown are general adult guidelines for personal tracking, not medical advice. Ask your doctor about your own targets.
