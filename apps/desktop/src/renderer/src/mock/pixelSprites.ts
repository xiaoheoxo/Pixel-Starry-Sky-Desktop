// 演示用的 32×32 像素材质（docs/ui/chat-images.md）：生成好的 PNG data URL
export const PIXEL_SPRITES = {
  crystal:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAA0ElEQVR42mNgGAVUACIaXv9BeMAsr3tx57/9jvMD44gBdQDMcpgD6O4IujoAW0KjmwOwxTOIPvn7M4YDaOKIQecAmOW4HEBVR+CKZ2IdQLFDKHEACFMUGvjimZADYBbTzQFa9ZsxMMXZkxIHICdcshxATDwPagfA5MjOmtgcgMsSdDnkqBsQByDro6iAQk+E6L5ELiPQfQ/Thy1t0NwByPrItnxQOAC9KMZmEEwenzjZlg8KB+CzhJjWEl0cgE8fxZYPCgdQ0vsZsB7TKCAWAACOJLkDdh0gRAAAAABJRU5ErkJggg==',
  shell:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAx0lEQVR42u2WwQ2DMAxFMwRDdJaOxiSdoDNwY4iqM3AE5WCRuLH944YDkr/0T4DfC/hASpFIJHK3TI/nrvVy8PZeqn7nV9XhIjQwD+fwlgDdN0SEwOVgVIDqluBwScK67pKQ4F4B2g0Yjr5eRIAvKAxHJXrkTImWgHTKnPVzVhODBCR4ayClFMi14KpEuXiaRBkuQG/CWuAfgZ6tb0E1AekwlYQmwAehAtrndAlQLQEL/LeAJoHCxT3oKYf3Pj/8vyD+lCIRbw4GPHj507mtNAAAAABJRU5ErkJggg==',
  wave: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAu0lEQVR42mNgGAUkAhENr//4MM0tlp+SjhdT3SHEWkwTh2Cz2P58H16MzSFUsZyQxfgcQrIj8Fk+78MBvJhiR+CynJDFuBxCcgggOwCb5YSyIbojqG45MWaQop5oB+AzjCoFEyWW/99nixOTlfhGHTCkHDDgiZCqtR61HTCgIQArkEiKCmo5Ark0hJlDlEOoXRSjV0pEVUzUroxIspxW1THV2gR0aZAMiibZoGiUDopm+aDomAyartmwBQBYVyS3/D9CagAAAABJRU5ErkJggg==',
} as const

/** 演示会话里引用的图片文件 */
export const DEMO_IMAGES: Record<string, string> = {
  'assets/fish/tide-crystal.png': PIXEL_SPRITES.crystal,
  'assets/fish/pearl-shell.png': PIXEL_SPRITES.shell,
  'assets/fish/leaping-wave.png': PIXEL_SPRITES.wave,
}
