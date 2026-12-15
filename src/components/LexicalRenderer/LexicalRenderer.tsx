'use client'

import React from 'react'
import Image from 'next/image'
import Link from 'next/link'
import type { SerializedEditorState } from '@payloadcms/richtext-lexical/lexical'
import { isInternalLink } from '@/utils/link-utils'
import { resolveLink, type ConstantLinksMap, type LinkType } from '@/utils/linkResolver'
import { renderArticleBlock } from '@/components/ArticleBlocks/ArticleBlocks'

/** Brand blue for inline links, matching the article blocks. */
const LINK_CLASS = 'text-[#1C566C] underline-offset-2 hover:underline'

interface LexicalRendererProps {
  content: SerializedEditorState | null | undefined
  constantLinksMap?: ConstantLinksMap
}

/**
 * Renders Lexical rich text content as HTML
 * This renderer converts Lexical nodes to React components
 */
export default function LexicalRenderer({ content, constantLinksMap }: LexicalRendererProps) {
  // Handle null/undefined content
  if (!content || !content.root) {
    return null
  }

  const rootNode = content.root

  if (!rootNode.children || !Array.isArray(rootNode.children) || rootNode.children.length === 0) {
    return null
  }

  const renderNode = (node: any, index: number): React.ReactNode => {
    if (!node) return null

    const nodeType = node.type || node.nodeType

    // Text node
    if (nodeType === 'text') {
      const text = node.text || ''
      if (!text) return null

      // Split text by newlines and render with <br> tags
      const textParts = text.split('\n')
      let formattedText: React.ReactNode = textParts.length > 1 
        ? textParts.map((part: string, partIndex: number) => (
            <React.Fragment key={`text-part-${index}-${partIndex}`}>
              {part}
              {partIndex < textParts.length - 1 && <br />}
            </React.Fragment>
          ))
        : text

      // Apply formatting (format is a bitmask)
      if (node.format !== undefined && node.format !== null) {
        const format = node.format

        // Build wrapper components - each format wraps the previous result
        // This creates nested components like <strong><em>text</em></strong>
        if (format & 1) formattedText = <strong key={`bold-${index}`}>{formattedText}</strong> // Bold (bit 0)
        if (format & 2) formattedText = <em key={`italic-${index}`}>{formattedText}</em> // Italic (bit 1)
        if (format & 4) formattedText = <s key={`strikethrough-${index}`}>{formattedText}</s> // Strikethrough (bit 2)
        if (format & 8) formattedText = <u key={`underline-${index}`}>{formattedText}</u> // Underline (bit 3)
        if (format & 16) formattedText = <code key={`code-${index}`} className="bg-[#F4F1EA] text-[#1C2F29] px-1 rounded">{formattedText}</code> // Code (bit 4)
        if (format & 32) formattedText = <sub key={`subscript-${index}`}>{formattedText}</sub> // Subscript (bit 5)
        if (format & 64) formattedText = <sup key={`superscript-${index}`}>{formattedText}</sup> // Superscript (bit 6)
      }

      return formattedText
    }

    // Paragraph
    if (nodeType === 'paragraph') {
      const children = node.children?.map((child: any, i: number) => renderNode(child, i)).filter(Boolean)
      
      // Don't render empty paragraphs
      if (!children || children.length === 0) {
        return null
      }

      return (
        <p key={`para-${index}`} className="text-[17px] md:text-[18px] leading-[1.7] mb-[18px]">
          {children}
        </p>
      )
    }

    // Heading
    if (nodeType === 'heading') {
      // Lexical stores the level as a string ("h3"); older shapes used a number.
      const rawTag = node.tag ?? node.headingTag ?? 2
      const level = typeof rawTag === 'string' ? Number(rawTag.replace(/^h/i, '')) : Number(rawTag)
      const headingTag = Number.isFinite(level) && level >= 1 && level <= 6 ? level : 2
      const children = node.children?.map((child: any, i: number) => renderNode(child, i)).filter(Boolean)
      
      if (!children || children.length === 0) {
        return null
      }

      const key = `heading-${index}`

      switch (headingTag) {
        case 1:
          return (
            <h1
              key={key}
              className="font-serif font-light text-[34px] md:text-[46px] leading-[1.12] text-[#1C2F29] mt-8 mb-4"
            >
              {children}
            </h1>
          )
        case 2:
          return (
            <h2
              key={key}
              className="font-serif font-light text-[28px] md:text-[34px] leading-[1.15] text-[#1C2F29] mt-11 mb-3.5"
            >
              {children}
            </h2>
          )
        case 3:
          return (
            <h3 key={key} className="text-[20px] md:text-[21px] font-bold text-[#1C566C] mt-7 mb-2.5">
              {children}
            </h3>
          )
        case 4:
          return (
            <h4 key={key} className="text-[18px] font-bold text-[#1C566C] mt-6 mb-2">
              {children}
            </h4>
          )
        case 5:
          return (
            <h5 key={key} className="text-[16px] font-bold text-[#1C2F29] mt-5 mb-2">
              {children}
            </h5>
          )
        case 6:
          return (
            <h6 key={key} className="text-[14px] font-bold uppercase tracking-[1px] text-[#1C566C] mt-5 mb-2">
              {children}
            </h6>
          )
        default:
          return (
            <h2
              key={key}
              className="font-serif font-light text-[28px] md:text-[34px] leading-[1.15] text-[#1C2F29] mt-11 mb-3.5"
            >
              {children}
            </h2>
          )
      }
    }

    // List
    if (nodeType === 'list') {
      const listType = node.listType || 'bullet'
      const Tag = listType === 'number' ? 'ol' : 'ul'
      const children = node.children?.map((child: any, i: number) => renderNode(child, i)).filter(Boolean)
      
      if (!children || children.length === 0) {
        return null
      }

      // Numbered lists must use decimal markers, not bullets.
      const marker = listType === 'number' ? 'list-decimal' : 'list-disc'

      return (
        <Tag key={`list-${index}`} className={`mb-5 ml-6 text-[17px] md:text-[18px] leading-[1.7] ${marker}`}>
          {children}
        </Tag>
      )
    }

    // List item
    if (nodeType === 'listitem') {
      const children = node.children?.map((child: any, i: number) => renderNode(child, i)).filter(Boolean)
      
      if (!children || children.length === 0) {
        return null
      }

      return (
        <li key={`listitem-${index}`} className="mb-2.5">
          {children}
        </li>
      )
    }

    // Quote / Blockquote
    if (nodeType === 'quote' || nodeType === 'blockquote') {
      const children = node.children?.map((child: any, i: number) => renderNode(child, i)).filter(Boolean)
      
      if (!children || children.length === 0) {
        return null
      }

      return (
        <blockquote key={`quote-${index}`} className="border-l-4 border-[#DAE684] pl-4 italic my-6 text-[17px] md:text-[18px] leading-[1.7] text-[#2D2321]">
          {children}
        </blockquote>
      )
    }

    // Link
    if (nodeType === 'link' || nodeType === 'autolink') {
      // Payload CMS Lexical stores the URL in node.fields.url; fall back to legacy shapes
      const url = node.fields?.url || node.url || node.href || '#'
      const newTab = node.fields?.newTab ?? (node.target === '_blank')
      const children = node.children?.map((child: any, i: number) => renderNode(child, i)).filter(Boolean)

      if (!children || children.length === 0) {
        return null
      }

      const isInternal = isInternalLink(url) && !newTab
      const LinkComponent = isInternal ? Link : 'a'
      const linkProps = isInternal
        ? { href: url, className: LINK_CLASS }
        : {
            href: url,
            target: newTab ? '_blank' : undefined,
            rel: newTab ? 'noopener noreferrer' : undefined,
            className: LINK_CLASS,
          }

      return (
        <LinkComponent
          key={`link-${index}`}
          {...linkProps}
        >
          {children}
        </LinkComponent>
      )
    }

    // Line break
    if (nodeType === 'linebreak') {
      return <br key={`br-${index}`} />
    }

    // Horizontal rule
    if (nodeType === 'horizontalrule' || nodeType === 'hr') {
      return <hr key={`hr-${index}`} className="my-8 border-[#E4E0D6]" />
    }

    // Upload/Image node (Payload Lexical upload blocks)
    if (nodeType === 'upload' || nodeType === 'image' || nodeType === 'payloadUpload') {
      // Try multiple possible structures for upload nodes
      let uploadValue: any = null

      // Check various possible locations for the upload value
      if (node.value) {
        uploadValue = node.value
      } else if (node.fields?.value) {
        uploadValue = node.fields.value
      } else if (node.relationTo === 'media' && node.id) {
        uploadValue = node.id
      }

      let imageUrl: string | null = null
      let imageAlt: string = ''

      // Handle different upload value structures
      if (uploadValue) {
        if (typeof uploadValue === 'string') {
          if (uploadValue.startsWith('http') || uploadValue.startsWith('/')) {
            imageUrl = uploadValue
          }
        } else if (typeof uploadValue === 'object' && uploadValue !== null) {
          imageUrl = uploadValue.url || uploadValue.filename || null
          imageAlt = uploadValue.alt || uploadValue.name || ''
        }
      }

      // Also check for direct properties on the node itself
      if (!imageUrl) {
        if (node.url) {
          imageUrl = node.url
        } else if (node.src) {
          imageUrl = node.src
        } else if (typeof node.media === 'object' && node.media !== null) {
          imageUrl = (node.media as any).url || (node.media as any).filename || null
          imageAlt = (node.media as any).alt || (node.media as any).name || ''
        }
      }

      if (!imageAlt) {
        imageAlt = node.alt || node.caption || ''
      }

      if (imageUrl) {
        return (
          <figure key={`upload-${index}`} className="my-8 relative w-full aspect-video">
            <Image
              src={imageUrl}
              alt={imageAlt || 'Blog image'}
              fill
              className="object-contain object-left"
              sizes="(max-width: 768px) 100vw, 80vw"
            />
            {imageAlt && (
              <figcaption className="mt-2 text-[14px] text-[#6f6a5f] italic text-center">
                {imageAlt}
              </figcaption>
            )}
          </figure>
        )
      }
    }

    // Payload Lexical block node (e.g. blogBanner inserted inline via BlocksFeature)
    if (nodeType === 'block') {
      const fields = node.fields || {}

      // Editorial article blocks (key takeaways, TOC, FAQ, CTA, …)
      const articleBlock = renderArticleBlock(fields, `block-${fields.blockType}-${index}`, constantLinksMap)
      if (articleBlock !== undefined) {
        return articleBlock
      }

      if (fields.blockType === 'blogBanner') {
        const image = fields.image
        const imgUrl = typeof image === 'object' && image !== null ? image.url : null
        const imgAlt = typeof image === 'object' && image !== null ? (image.alt || '') : ''
        const imgW = typeof image === 'object' && image !== null ? (image.width || 800) : 800
        const imgH = typeof image === 'object' && image !== null ? (image.height || 400) : 400

        if (!imgUrl) return null

        const link = resolveLink(
          {
            linkType: fields.linkType as LinkType,
            page: fields.page,
            customUrl: fields.customUrl,
            constantLink: fields.constantLink,
            calLink: fields.calLink,
            calNamespace: fields.calNamespace,
            openInNewTab: fields.openInNewTab,
            disabled: fields.disabled,
          },
          constantLinksMap,
        )

        const img = (
          <Image
            src={imgUrl}
            alt={imgAlt}
            width={imgW}
            height={imgH}
            className="w-full h-auto"
            sizes="(max-width: 768px) 100vw, 80vw"
          />
        )

        return (
          <div key={`block-banner-${index}`} className="my-8">
            {link.href && !link.disabled ? (
              <Link
                href={link.href}
                target={link.openInNewTab ? '_blank' : undefined}
                rel={link.openInNewTab ? 'noopener noreferrer' : undefined}
              >
                {img}
              </Link>
            ) : (
              img
            )}
          </div>
        )
      }

      return null
    }

    // Default: render children if they exist
    if (node.children && Array.isArray(node.children) && node.children.length > 0) {
      const children = node.children.map((child: any, i: number) => renderNode(child, i)).filter(Boolean)
      
      if (children.length > 0) {
        return (
          <React.Fragment key={`fragment-${index}`}>
            {children}
          </React.Fragment>
        )
      }
    }

    return null
  }

  const children = rootNode.children
    .map((node: any, index: number) => renderNode(node, index))
    .filter(Boolean)

  if (children.length === 0) {
    return null
  }

  return <div className="text-[#2D2321]">{children}</div>
}

