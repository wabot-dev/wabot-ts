// Only bundled (never imported by Node): checks CSS inlining and </script> escaping.
import { defineWidget } from '@/ui/client'
import styles from './Styled.module.css'

const closing = '</script><script>alert(1)</script>'

function Styled() {
  return <div class={styles.card}>{closing}</div>
}

export default defineWidget(Styled)
