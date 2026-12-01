// constants/theme.ts imports @/global.css for its side effects (styles on the
// web build). TypeScript has no built-in notion of .css modules, so declare
// them: the import carries no values, only the stylesheet.
declare module '*.css';
