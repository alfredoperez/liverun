type User = { name?: string };

function shout(user: User): string {
  return user.name!.toUpperCase();
}

shout({ name: 'ok' });

// The next call throws inside `shout`, on line 4.
shout({});

'never reached';
