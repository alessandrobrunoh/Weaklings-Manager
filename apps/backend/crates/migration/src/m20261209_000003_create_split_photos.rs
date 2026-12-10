//! Photos posted in a split's Discord forum post.
//!
//! The bot records each image attachment; nothing is downloaded. A row keeps the Discord ids
//! (thread, message, attachment) and the last signed CDN URL with its expiry, so the backend can
//! refresh the URL through Discord when it expires.

use sea_orm_migration::prelude::*;

/// Migration for `split_photos`.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(SplitPhotos::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(SplitPhotos::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(SplitPhotos::SplitId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(SplitPhotos::ThreadId)
                            .string_len(64)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(SplitPhotos::MessageId)
                            .string_len(64)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(SplitPhotos::AttachmentId)
                            .string_len(64)
                            .not_null()
                            .unique_key(),
                    )
                    .col(ColumnDef::new(SplitPhotos::AuthorDiscordId).string_len(64))
                    .col(
                        ColumnDef::new(SplitPhotos::Filename)
                            .string_len(255)
                            .not_null(),
                    )
                    .col(ColumnDef::new(SplitPhotos::ContentType).string_len(100))
                    .col(ColumnDef::new(SplitPhotos::Width).integer())
                    .col(ColumnDef::new(SplitPhotos::Height).integer())
                    .col(ColumnDef::new(SplitPhotos::Size).big_integer())
                    .col(ColumnDef::new(SplitPhotos::Url).text().not_null())
                    .col(ColumnDef::new(SplitPhotos::UrlExpiresAt).timestamp_with_time_zone())
                    .col(
                        ColumnDef::new(SplitPhotos::PostedAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(SplitPhotos::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .from(SplitPhotos::Table, SplitPhotos::SplitId)
                            .to(Splits::Table, Splits::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("idx_split_photos_split")
                    .table(SplitPhotos::Table)
                    .col(SplitPhotos::SplitId)
                    .col(SplitPhotos::PostedAt)
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("idx_split_photos_message")
                    .table(SplitPhotos::Table)
                    .col(SplitPhotos::MessageId)
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(Table::drop().table(SplitPhotos::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden)]
enum Splits {
    Table,
    Id,
}

#[derive(DeriveIden)]
enum SplitPhotos {
    Table,
    Id,
    SplitId,
    ThreadId,
    MessageId,
    AttachmentId,
    AuthorDiscordId,
    Filename,
    ContentType,
    Width,
    Height,
    Size,
    Url,
    UrlExpiresAt,
    PostedAt,
    CreatedAt,
}
