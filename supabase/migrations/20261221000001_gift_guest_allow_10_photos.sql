-- Allow up to 10 reference photos per guest gift draft (1 primary face + up to 9 kids/pets/family/memory photos).
create or replace function public.gift_guest_create(p_id uuid,p_hash text,p_ip text,p_fields jsonb,p_photos jsonb)
returns void language plpgsql security invoker set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtext('gift-guest-intake'));
 if exists(select 1 from public.gift_guest_drafts where id=p_id and secret_hash=p_hash and fields=p_fields and photos=p_photos) then return; end if;
 if (select count(*) from public.gift_guest_drafts where ip_hash=p_ip and created_at>now()-interval '1 day')>=10
 or (select count(*) from public.gift_guest_drafts where created_at>now()-interval '1 day')>=500 then raise exception 'UPLOAD_LIMIT'; end if;
 if jsonb_array_length(p_photos)>10 or length(p_hash)<>64 or length(p_ip)<>64 then raise exception 'GIFT_INVALID'; end if;
 insert into public.gift_guest_drafts(id,secret_hash,ip_hash,fields,photos) values(p_id,p_hash,p_ip,p_fields,p_photos);
end $$;
