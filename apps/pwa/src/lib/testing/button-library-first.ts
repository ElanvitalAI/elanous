// For tests that put up a made-up page and load screens inside it. The button library (Base UI) asks once, when it is loaded, whether there is a
// page, and every test file after it in the same run lives with the answer: ChatLayout.test.tsx then failed 98 times with «HTMLElement is not defined».
// Imported at the top of such a test, it is loaded before the page stands. react-dom is not loaded here: it has to meet the page.
import '@base-ui/utils/useIsoLayoutEffect';
