import type { IconPathData } from './KettuIconData';

export const SESSION_ICON_PATHS: Map<string, IconPathData[]> = new Map<string, IconPathData[]>([
  ['terminal', [
    { d: 'M3 6 Q3 4 5 4 H19 Q21 4 21 6 V18 Q21 20 19 20 H5 Q3 20 3 18 Z M7 9 L10 12 L7 15 M12 15 H17', strokeWidth: 1.6, filled: false },
  ]],
  ['brain', [
    { d: 'M12 5 C10 1 5 3 5 7 C2 8 2 13 5 14 C4 19 8 21 12 18 C16 21 20 19 19 14 C22 13 22 8 19 7 C19 3 14 1 12 5 Z M12 5 V18 M5 7 Q9 7 9 10 M19 7 Q15 7 15 10 M5 14 L8 13 M19 14 L16 13', strokeWidth: 1.6, filled: false },
  ]],
  ['clock', [
    { d: 'M12 3 A9 9 0 1 1 11.99 3 Z M12 7 V12 L15 14', strokeWidth: 1.7, filled: false },
  ]],
  ['trash', [
    { d: 'M5 6 H19 M9 6 V4 H15 V6 M7 6 L8 20 H16 L17 6 M10 10 V16 M14 10 V16', strokeWidth: 1.6, filled: false },
  ]],
  ['camera', [
    { d: 'M4 7 H8 L10 4 H14 L16 7 H20 Q21 7 21 9 V18 Q21 20 19 20 H5 Q3 20 3 18 V9 Q3 7 4 7 Z M12 10 A3 3 0 1 1 11.99 10 Z', strokeWidth: 1.6, filled: false },
  ]],
  ['plug', [
    { d: 'M9 3 V8 M15 3 V8 M6 8 H18 M8 8 V12 A4 4 0 0 0 16 12 V8 M12 16 V21', strokeWidth: 1.7, filled: false },
  ]],
  ['windows', [
    { d: 'M3 5 L11 4 V11 H3Z M12 4 L21 3 V11 H12Z M3 12 H11 V20 L3 19Z M12 12 H21 V21 L12 20Z', strokeWidth: 0, filled: true },
  ]],
  ['send-up', [
    { d: 'M12 19 V5 M6 11 L12 5 L18 11', strokeWidth: 2.4, filled: false },
  ]],
  ['compact', [
    { d: 'M11.4333 16.0659L8.6912 15.9658C8.28365 15.951 7.96094 15.6163 7.96094 15.2084L7.96094 12.5936M13.4609 10.5659L8.41716 15.5843', strokeWidth: 1.5, filled: false },
    { d: 'M22 7C22 8.8856 22 9.8284 21.4142 10.4142C20.8284 11 19.8856 11 18 11H17C15.1144 11 14.1716 11 13.5858 10.4142C13 9.8284 13 8.8856 13 7L13 6C13 4.1144 13 3.1716 13.5858 2.5858C14.1716 2 15.1144 2 17 2L18 2C19.8856 2 20.8284 2 21.4142 2.5858C22 3.1716 22 4.1144 22 6V7Z', strokeWidth: 1.5, filled: false },
    { d: 'M22 15.5V13.5M10 22H14M2 10L2 14M10.5 2L8.5 2M21.9401 18.5C21.7861 19.5656 21.4865 20.321 20.9037 20.9038C20.321 21.4865 19.5656 21.7861 18.5 21.9401M5.5 21.9401C4.4344 21.7861 3.679 21.4865 3.0963 20.9037C2.5135 20.321 2.2139 19.5656 2.0599 18.5M2.0599 5.5C2.2139 4.4344 2.5135 3.679 3.0963 3.0963C3.679 2.5135 4.4344 2.2139 5.5 2.0599', strokeWidth: 1.5, filled: false },
  ]],
  ['mcp', [
    { d: 'M15.5 2V6M8.5 6V2', strokeWidth: 1.5, filled: false },
    { d: 'M6.00446 7.61331C5.93719 6.74273 6.63957 6 7.53014 6H16.4699C17.3604 6 18.0628 6.74273 17.9955 7.61331L17.8117 9.99197C17.6796 11.7019 17.1011 13.3498 16.132 14.7773L15.5312 15.6622C14.9638 16.4979 14.0077 17 12.9838 17H11.0162C9.99228 17 9.03617 16.4979 8.46881 15.6622L7.86803 14.7773C6.89885 13.3498 6.32041 11.7019 6.18827 9.99197L6.00446 7.61331Z', strokeWidth: 1.5, filled: false },
    { d: 'M12 17V22', strokeWidth: 1.5, filled: false },
    { d: 'M11 9H13', strokeWidth: 1.5, filled: false },
  ]],
  ['power', [
    { d: 'M7.86907 4C4.97674 5.49689 3 8.51664 3 11.9981C3 16.9686 7.02944 20.9981 12 20.9981C16.9706 20.9981 21 16.9686 21 11.9981C21 8.51664 19.0233 5.49689 16.1309 4', strokeWidth: 1.5, filled: false },
    { d: 'M12 3V10', strokeWidth: 1.5, filled: false },
  ]],
  ['speed', [
    { d: 'M13.5 13L17 9M14 15C14 16.1046 13.1046 17 12 17C10.8954 17 10 16.1046 10 15C10 13.8954 10.8954 13 12 13C13.1046 13 14 13.8954 14 15Z', strokeWidth: 1.5, filled: false },
    { d: 'M6 12C6 8.68629 8.68629 6 12 6C13.0929 6 14.1175 6.29218 15 6.80269', strokeWidth: 1.5, filled: false },
    { d: 'M2.50006 12.0001C2.50006 7.52172 2.50006 5.28255 3.8913 3.8913C5.28255 2.50006 7.52172 2.50006 12.0001 2.50006C16.4784 2.50006 18.7176 2.50006 20.1088 3.8913C21.5001 5.28255 21.5001 7.52172 21.5001 12.0001C21.5001 16.4784 21.5001 18.7176 20.1088 20.1088C18.7176 21.5001 16.4784 21.5001 12.0001 21.5001C7.52172 21.5001 5.28255 21.5001 3.8913 20.1088C2.50006 18.7176 2.50006 16.4784 2.50006 12.0001Z', strokeWidth: 1.5, filled: false },
  ]],
  ['timer', [
    { d: 'M15 2H10', strokeWidth: 1.5, filled: false },
    { d: 'M4 13.5C4 8.80558 7.80558 5 12.5 5C14.8472 5 16.9722 5.95139 18.5104 7.48959M18.5104 7.48959C20.0486 9.02779 21 11.1528 21 13.5C21 18.1944 17.1944 22 12.5 22H3M18.5104 7.48959L20 6', strokeWidth: 1.5, filled: false },
    { d: 'M8 19H3', strokeWidth: 1.5, filled: false },
    { d: 'M6 16H3', strokeWidth: 1.5, filled: false },
    { d: 'M12.5 13.5L16 10', strokeWidth: 1.5, filled: false },
  ]],
  ['bolt', [
    { d: 'M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z', strokeWidth: 1.6, filled: false },
  ]],
  ['pause', [
    { d: 'M7 5H10V19H7V5Z', strokeWidth: 1.6, filled: false },
    { d: 'M14 5H17V19H14V5Z', strokeWidth: 1.6, filled: false },
  ]],
  ['play', [
    { d: 'M7 4.5L19 12L7 19.5V4.5Z', strokeWidth: 1.6, filled: false },
  ]],
  ['panel', [
    { d: 'M4 5C4 3.89543 4.89543 3 6 3H18C19.1046 3 20 3.89543 20 5V19C20 20.1046 19.1046 21 18 21H6C4.89543 21 4 20.1046 4 19V5Z', strokeWidth: 1.5, filled: false },
    { d: 'M14.5 3V21', strokeWidth: 1.5, filled: false },
  ]],
  ['copy', [
    { d: 'M9 9H19C20.1046 9 21 9.89543 21 11V19C21 20.1046 20.1046 21 19 21H11C9.89543 21 9 20.1046 9 19V9Z', strokeWidth: 1.5, filled: false },
    { d: 'M5 15H4C3.44772 15 3 14.5523 3 14V5C3 3.89543 3.89543 3 5 3H14C14.5523 3 15 3.44772 15 4V5', strokeWidth: 1.5, filled: false },
  ]],
  ['key', [
    { d: 'M8.5 15.5A4.5 4.5 0 1 0 8.5 6.5A4.5 4.5 0 1 0 8.5 15.5Z', strokeWidth: 1.6, filled: false },
    { d: 'M12.5 11H21M18 11V14.5M15 11V13.5', strokeWidth: 1.6, filled: false },
  ]],
  ['archive', [
    { d: 'M3 5H21V9H3V5Z', strokeWidth: 1.5, filled: false },
    { d: 'M5 9V19C5 20.1046 5.89543 21 7 21H17C18.1046 21 19 20.1046 19 19V9', strokeWidth: 1.5, filled: false },
    { d: 'M9.5 13.5H14.5', strokeWidth: 1.5, filled: false },
  ]],
  ['unlink', [
    { d: 'M10 13.5L8.5 15C7.11929 16.3807 7.11929 18.6193 8.5 20C9.88071 21.3807 12.1193 21.3807 13.5 20L15 18.5', strokeWidth: 1.6, filled: false },
    { d: 'M14 10.5L15.5 9C16.8807 7.61929 16.8807 5.38071 15.5 4C14.1193 2.61929 11.8807 2.61929 10.5 4L9 5.5', strokeWidth: 1.6, filled: false },
    { d: 'M4 4L20 20', strokeWidth: 1.6, filled: false },
  ]],
  ['at', [
    { d: 'M16 12A4 4 0 1 1 12 8A4 4 0 0 1 16 12ZM16 12V13.5A2.5 2.5 0 0 0 21 13.5V12A9 9 0 1 0 15.5 20.3', strokeWidth: 1.6, filled: false },
  ]],
  ['server', [
    { d: 'M4 5C4 3.89543 4.89543 3 6 3H18C19.1046 3 20 3.89543 20 5V9C20 10.1046 19.1046 11 18 11H6C4.89543 11 4 10.1046 4 9V5Z', strokeWidth: 1.5, filled: false },
    { d: 'M4 15C4 13.8954 4.89543 13 6 13H18C19.1046 13 20 13.8954 20 15V19C20 20.1046 19.1046 21 18 21H6C4.89543 21 4 20.1046 4 19V15Z', strokeWidth: 1.5, filled: false },
    { d: 'M7.5 7H7.51M7.5 17H7.51', strokeWidth: 2, filled: false },
  ]],
  ['wifi-off', [
    { d: 'M3 3L21 21', strokeWidth: 1.6, filled: false },
    { d: 'M8.5 16.5C10.433 14.8 13.567 14.8 15.5 16.5', strokeWidth: 1.6, filled: false },
    { d: 'M5 12.5C7.1 10.7 9.6 9.9 12 10', strokeWidth: 1.6, filled: false },
    { d: 'M12 19.5H12.01', strokeWidth: 2.2, filled: false },
  ]],
  ['x-circle', [
    { d: 'M22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12Z', strokeWidth: 1.5, filled: false },
    { d: 'M15 9L9 15M9 9L15 15', strokeWidth: 1.5, filled: false },
  ]],
  ['file', [
    { d: 'M14 3H7C5.89543 3 5 3.89543 5 5V19C5 20.1046 5.89543 21 7 21H17C18.1046 21 19 20.1046 19 19V8L14 3Z', strokeWidth: 1.5, filled: false },
    { d: 'M14 3V8H19', strokeWidth: 1.5, filled: false },
  ]],
  ['refresh', [
    { d: 'M20 11A8 8 0 1 0 18.3 16.5', strokeWidth: 1.6, filled: false },
    { d: 'M20 4V11H13', strokeWidth: 1.6, filled: false },
  ]],
  ['stop-circle', [
    { d: 'M22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12Z', strokeWidth: 1.5, filled: false },
    { d: 'M9 9H15V15H9V9Z', strokeWidth: 1.5, filled: false },
  ]],
  ['up-down', [
    { d: 'M8 9L12 5L16 9M8 15L12 19L16 15', strokeWidth: 1.6, filled: false },
  ]],
  ['chevron-left', [
    { d: 'M15 6C15 6 9 10.4189 9 12C9 13.5812 15 18 15 18', strokeWidth: 1.5, filled: false },
  ]],
  // Workflow flowchart mark (matches iOS Icons.xcassets/flowchart.symbolset).
  ['flowchart', [
    { d: 'M9 3.5H15C16.1 3.5 16.5 3.9 16.5 5C16.5 6.1 16.1 6.5 15 6.5H9C7.9 6.5 7.5 6.1 7.5 5C7.5 3.9 7.9 3.5 9 3.5Z', strokeWidth: 1.5, filled: false },
    { d: 'M12 9.2L14.8 12L12 14.8L9.2 12Z', strokeWidth: 1.5, filled: false },
    { d: 'M9 17.5H15C16.1 17.5 16.5 17.9 16.5 19C16.5 20.1 16.1 20.5 15 20.5H9C7.9 20.5 7.5 20.1 7.5 19C7.5 17.9 7.9 17.5 9 17.5Z', strokeWidth: 1.5, filled: false },
    { d: 'M12 6.5V9.2M12 14.8V17.5', strokeWidth: 1.5, filled: false },
    { d: 'M7.5 5H5.5C4.2 5 3.5 5.7 3.5 7V10C3.5 11.3 4.2 12 5.5 12H9.2', strokeWidth: 1.5, filled: false },
    { d: 'M14.8 12H18.5C19.8 12 20.5 12.7 20.5 14V17C20.5 18.3 19.8 19 18.5 19H16.5', strokeWidth: 1.5, filled: false },
  ]],
  ['subsession', [
    { d: 'M5 4V11C5 13.7614 7.23858 16 10 16H19', strokeWidth: 1.6, filled: false },
    { d: 'M15.5 12.5L19 16L15.5 19.5', strokeWidth: 1.6, filled: false },
  ]],
  ['alert-circle', [
    { d: 'M22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12Z', strokeWidth: 1.5, filled: false },
    { d: 'M12 8V12.5', strokeWidth: 1.5, filled: false },
    { d: 'M12 16V16.01', strokeWidth: 2, filled: false },
  ]],
  ['pr', [
    { d: 'M6 4A2 2 0 1 0 6 8A2 2 0 1 0 6 4Z', strokeWidth: 1.5, filled: false },
    { d: 'M6 16A2 2 0 1 0 6 20A2 2 0 1 0 6 16Z', strokeWidth: 1.5, filled: false },
    { d: 'M18 16A2 2 0 1 0 18 20A2 2 0 1 0 18 16Z', strokeWidth: 1.5, filled: false },
    { d: 'M6 8V16', strokeWidth: 1.5, filled: false },
    { d: 'M18 16V10C18 7.5 16.5 6 14 6H12M14 4L12 6L14 8', strokeWidth: 1.5, filled: false },
  ]],
  ['merge', [
    { d: 'M6 4A2 2 0 1 0 6 8A2 2 0 1 0 6 4Z', strokeWidth: 1.5, filled: false },
    { d: 'M6 16A2 2 0 1 0 6 20A2 2 0 1 0 6 16Z', strokeWidth: 1.5, filled: false },
    { d: 'M18 16A2 2 0 1 0 18 20A2 2 0 1 0 18 16Z', strokeWidth: 1.5, filled: false },
    { d: 'M6 8V16', strokeWidth: 1.5, filled: false },
    { d: 'M6 8C6 13 10 18 16 18', strokeWidth: 1.5, filled: false },
  ]],
]);
